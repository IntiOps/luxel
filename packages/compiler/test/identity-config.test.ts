// Sprint 13.5, S1 review round 1 (ADR-065): `identity` in luxel.config.ts is checked by the build before
// anything is written. A key set URL with credentials, a query or a fragment would otherwise be copied
// into luxel.config.json (a compiled artifact) before luxel-host refuses it at start. The diagnostic
// names the field, never the value.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { buildProject, formatText } from '../src/index.js';

const PACKAGE = join(import.meta.dirname, '..', '..');
const TMP = join(PACKAGE, 'test', '.tmp-identity-config');
mkdirSync(TMP, { recursive: true });
after(() => rmSync(TMP, { recursive: true, force: true }));

const VIEW = `
import { Stack, Text, View } from '@luxel-framework/ui';
export default () => (
  <View title="Home" dataClass="internal">
    <Text id="t" as="h1">Home</Text>
  </View>
);
`;

async function build(identity: string, edit: (config: string) => string = (config) => config) {
  const root = mkdtempSync(join(TMP, 'app-'));
  mkdirSync(join(root, 'src', 'views'), { recursive: true });
  mkdirSync(join(root, 'server'), { recursive: true });
  writeFileSync(join(root, 'luxel.config.ts'), edit(`import { defineConfig } from '@luxel-framework/compiler/config';\nexport default defineConfig({ lang: 'en', server: { bindings: './server/bindings.mjs' }, variants: { dom: { renderer: 'dom', projection: 'slots' } }, views: {}, home: '/dom/home', identity: ${identity} });\n`));
  writeFileSync(join(root, 'server', 'bindings.mjs'), 'export const views = [];\n');
  writeFileSync(join(root, 'server', 'contract.ts'), "import { allow, collection, defineContract, text } from '@luxel-framework/compiler/config';\nexport default defineContract({ home: { subject: 'none', lockScope: 'user', load: allow(['user']), state: { rows: collection({ key: 'id', fields: { label: text() } }) }, events: { 'x.go': allow(['user'], { target: 'own' }) } } });\n");
  writeFileSync(join(root, 'src', 'views', 'home.view.tsx'), VIEW.replace('Stack, ', ''));
  const result = await buildProject({ root });
  return { result, text: formatText(result.diagnostics, root), written: [...result.files.keys()] };
}

const identity = (jwksUrl: string) => `{ mode: 'gateway-jwt', issuer: 'https://sso.example.test/realms/acme', authorizedParty: 'luxel-app', jwksUrl: ${JSON.stringify(jwksUrl)} }`;

test('review M5: a jwksUrl with credentials, a query or a fragment fails the build (LUXEL-E024) and nothing is written; the message never holds the value', async () => {
  const SECRET = 'build-secret-value';
  for (const url of [`https://user:${SECRET}@sso.example.test/certs`, `https://${SECRET}@sso.example.test/certs`, `https://sso.example.test/certs?key=${SECRET}`, `https://sso.example.test/certs#${SECRET}`, `ftp://sso.example.test/${SECRET}`, 'not a url']) {
    const { result, text, written } = await build(identity(url));
    assert.equal(result.ok, false, `${url}: refused`);
    assert.ok(result.diagnostics.some((d) => d.code === 'LUXEL-E024' && /identity\.jwksUrl/.test(d.message)), `${url}: ${text}`);
    assert.ok(!written.includes('luxel.config.json'), `${url}: no host config written`);
    assert.ok(!text.includes(SECRET), `${url}: the value is not in the diagnostic`);
  }
  // Control: a plain https URL builds and is written as given.
  const ok = await build(identity('https://sso.example.test/realms/acme/protocol/openid-connect/certs'));
  assert.equal(ok.result.ok, true, ok.text);
  const config = JSON.parse((ok.result.files.get('luxel.config.json') as Buffer).toString('utf8'));
  assert.equal(config.identity.jwksUrl, 'https://sso.example.test/realms/acme/protocol/openid-connect/certs');
});

test('review round 2: an unknown identity field or a value of the wrong kind fails the build (LUXEL-E024); only the known fields are written', async () => {
  const SECRET = 'client-secret-value';
  const base = `mode: 'gateway-jwt', issuer: 'https://sso.example.test/realms/acme', authorizedParty: 'luxel-app', jwksUrl: 'https://sso.example.test/certs'`;
  for (const extra of [`clientSecret: '${SECRET}'`, `audience: { secret: '${SECRET}' }`, `requiredClaims: ['sub', { s: '${SECRET}' }]`, `clockSkewSeconds: '${SECRET}'`]) {
    const { result, text, written } = await build(`{ ${base}, ${extra} }`);
    assert.equal(result.ok, false, `${extra}: refused`);
    assert.ok(result.diagnostics.some((d) => d.code === 'LUXEL-E024' && /config\.identity/.test(d.message)), `${extra}: ${text}`);
    assert.ok(!written.includes('luxel.config.json'), `${extra}: no host config written`);
    assert.ok(!text.includes(SECRET), `${extra}: the value is not in the diagnostic`);
  }
  // Control: the known fields build, and exactly those are written.
  const ok = await build(`{ ${base}, requiredClaims: ['sub'], clockSkewSeconds: 30 }`);
  assert.equal(ok.result.ok, true, ok.text);
  const config = JSON.parse((ok.result.files.get('luxel.config.json') as Buffer).toString('utf8'));
  assert.deepEqual(Object.keys(config.identity).sort(), ['authorizedParty', 'clockSkewSeconds', 'issuer', 'jwksUrl', 'mode', 'requiredClaims']);
});

test('review round 3: a list with its own toJSON (or a hole) never reaches luxel.config.json as given', async () => {
  const SECRET = 'tojson-secret-value';
  const base = `mode: 'gateway-jwt', issuer: 'https://sso.example.test/realms/acme', authorizedParty: 'luxel-app', jwksUrl: 'https://sso.example.test/certs'`;
  const withToJson = await build(`{ ${base}, requiredClaims: Object.assign(['sub'], { toJSON: () => ({ secret: '${SECRET}' }) }) }`);
  if (withToJson.result.ok) {
    const written = (withToJson.result.files.get('luxel.config.json') as Buffer).toString('utf8');
    assert.ok(!written.includes(SECRET), 'the replacement object is not written');
    assert.deepEqual(JSON.parse(written).identity.requiredClaims, ['sub'], 'the checked values are written');
  } else assert.ok(!withToJson.written.includes('luxel.config.json'));
  const holed = await build(`{ ${base}, requiredClaims: [, 'sub'] }`);
  assert.equal(holed.result.ok, false, 'a hole is not a claim name');
  assert.ok(!holed.written.includes('luxel.config.json'));
});

test('review round 7: credentials in a URL-shaped issuer, audience or authorized party (or a query in the issuer) fail the build; nothing is written', async () => {
  const SECRET = 'issuer-build-secret';
  const jwks = `jwksUrl: 'https://sso.example.test/certs'`;
  for (const fields of [
    `issuer: 'https://user:${SECRET}@sso.example.test/realms/acme', authorizedParty: 'luxel-app'`,
    `issuer: 'https://sso.example.test/realms/acme?k=${SECRET}', authorizedParty: 'luxel-app'`,
    `issuer: 'https://sso.example.test/realms/acme', audience: ['account', 'https://u:${SECRET}@api.example.test/']`,
    `issuer: 'https://sso.example.test/realms/acme', authorizedParty: 'https://${SECRET}@client.example.test/'`,
  ]) {
    const { result, text, written } = await build(`{ mode: 'gateway-jwt', ${fields}, ${jwks} }`);
    assert.equal(result.ok, false, fields);
    assert.ok(result.diagnostics.some((d) => d.code === 'LUXEL-E024' && /config\.identity\.(issuer|audience|authorizedParty)/.test(d.message)), text);
    assert.ok(!written.includes('luxel.config.json'), 'nothing written');
    assert.ok(!text.includes(SECRET), 'the value is not in the diagnostic');
  }
});

test('review round 9: a query or a fragment in a URL-shaped audience or authorized party fails the build; nothing is written', async () => {
  const SECRET = 'aud-query-secret';
  for (const fields of [`audience: 'https://api.example.test/?key=${SECRET}'`, `authorizedParty: 'https://client.example.test/#${SECRET}'`]) {
    const { result, text, written } = await build(`{ mode: 'gateway-jwt', issuer: 'https://sso.example.test/realms/acme', ${fields}, jwksUrl: 'https://sso.example.test/certs' }`);
    assert.equal(result.ok, false, fields);
    assert.ok(!written.includes('luxel.config.json'));
    assert.ok(!text.includes(SECRET));
  }
});

// S1u-4 (blind review round 21, ADR-065 §24, M-CONFIG): a bare "?", "#" or "@" parses to an EMPTY query, fragment or
// user name, and the build writes the value as it is given: the delimiters are looked for in the written value.
test('S1u: an empty query, fragment or credentials delimiter in jwksUrl, the issuer or a URL-shaped audience or authorized party fails the build (LUXEL-E024); nothing is written; control: the same values without it are written as given', async () => {
  const base = { issuer: 'https://sso.example.test/realms/acme', authorizedParty: 'luxel-app', jwksUrl: 'https://sso.example.test/certs' };
  const config = (fields: Record<string, unknown>) => `{ mode: 'gateway-jwt', ${Object.entries({ ...base, ...fields }).map(([name, value]) => `${name}: ${JSON.stringify(value)}`).join(', ')} }`;
  for (const [field, value] of [
    ['jwksUrl', 'https://sso.example.test/certs?'],
    ['jwksUrl', 'https://sso.example.test?'],
    ['jwksUrl', 'https://sso.example.test/certs#'],
    ['jwksUrl', 'https://@sso.example.test/certs'],
    ['issuer', 'https://sso.example.test/realms/acme?'],
    ['issuer', 'https://sso.example.test/realms/acme#'],
    ['issuer', 'https://@sso.example.test/realms/acme'],
    ['audience', 'https://api.example.test/?'],
    ['authorizedParty', 'https://client.example.test/#'],
  ] as const) {
    const { result, text, written } = await build(config({ [field]: value }));
    assert.equal(result.ok, false, `${field}: ${value}: refused`);
    assert.ok(result.diagnostics.some((d) => d.code === 'LUXEL-E024' && new RegExp(`identity(\\.|: ")${field}`).test(d.message)), `${field}: ${value}: ${text}`);
    assert.ok(!written.includes('luxel.config.json'), `${field}: ${value}: no host config written`);
  }
  const ok = await build(config({ audience: 'https://api.example.test/', jwksUrl: 'https://sso.example.test/realms/a@b/certs' }));
  assert.equal(ok.result.ok, true, ok.text);
  const written = JSON.parse((ok.result.files.get('luxel.config.json') as Buffer).toString('utf8'));
  assert.equal(written.identity.jwksUrl, 'https://sso.example.test/realms/a@b/certs', 'control: an "@" in the path is no credential');
  assert.equal(written.identity.audience, 'https://api.example.test/');
});

test("Sprint 13.5 (the pilot's needs): jwksHttpInCluster builds as a boolean with an in-cluster http jwksUrl and is written; another kind fails the build", async () => {
  const pilot = (flag: string) => `{ mode: 'gateway-jwt', issuer: 'https://idp.example.net/realms/development', authorizedParty: 'app-frontend-dev', jwksUrl: 'http://keycloak.oauth.svc.cluster.local:8080/realms/development/protocol/openid-connect/certs', jwksHttpInCluster: ${flag} }`;
  const ok = await build(pilot('true'));
  assert.equal(ok.result.ok, true, ok.text);
  const config = JSON.parse((ok.result.files.get('luxel.config.json') as Buffer).toString('utf8'));
  assert.equal(config.identity.jwksHttpInCluster, true);
  assert.equal(config.identity.issuer, 'https://idp.example.net/realms/development');
  assert.equal(config.identity.jwksUrl, 'http://keycloak.oauth.svc.cluster.local:8080/realms/development/protocol/openid-connect/certs');
  const bad = await build(pilot("'yes'"));
  assert.equal(bad.result.ok, false);
  assert.ok(bad.result.diagnostics.some((d) => d.code === 'LUXEL-E024' && /identity\.jwksHttpInCluster/.test(d.message)), bad.text);
});

// Sprint 12.6 E5 (item 19): the gateway's own sign-out path, where a <Logout> form goes after the host ended the Luxel
// session. One plain path of this origin; the build writes it as given, and refuses (without repeating it) any other.
test('E5 (item 19): identity.signOutPath builds as one plain path of this origin and is written; a URL, a query or a framework path fails the build and nothing is written', async () => {
  const base = `mode: 'gateway-jwt', issuer: 'https://sso.example.test/realms/acme', authorizedParty: 'luxel-app', jwksUrl: 'https://sso.example.test/certs'`;
  const ok = await build(`{ ${base}, signOutPath: '/oauth2/logout' }`);
  assert.equal(ok.result.ok, true, ok.text);
  const config = JSON.parse((ok.result.files.get('luxel.config.json') as Buffer).toString('utf8'));
  assert.equal(config.identity.signOutPath, '/oauth2/logout');
  for (const value of ['https://evil.example.test/logout', '//evil.example.test/logout', '/oauth2/logout?rd=https://evil.example.test', '/_luxel/logout', '/a/../logout']) {
    const bad = await build(`{ ${base}, signOutPath: ${JSON.stringify(value)} }`);
    assert.equal(bad.result.ok, false, `${value}: refused`);
    assert.ok(bad.result.diagnostics.some((d) => d.code === 'LUXEL-E024' && /signOutPath/.test(d.message)), `${value}: ${bad.text}`);
    assert.ok(!bad.written.includes('luxel.config.json'), `${value}: no host config written`);
    assert.ok(!bad.text.includes(value), `${value}: the value is not in the diagnostic`);
  }
});

// S1t (blind review round 20; ADR-065 §24, class C): a value that is none of a field's allowed values can be
// anything, a secret included. The review's example read it from the environment
// (`algorithms: ['RS256', process.env.OIDC_CLIENT_SECRET]`): that read is refused while luxel.config.ts is evaluated
// (LUXEL-E054, the build-time traps), but the traps are a guard against mistakes, not a sandbox, and a value that
// reaches the config another way (a literal, a constant of another module, a file) was written.
// The build runs the host's own rules (`checkIdentityConfig`, @luxel-framework/check) before it writes anything.
test('S1t: a value the host would refuse at start is refused by the build, never written and never repeated: a secret-looking entry in algorithms, tokenHeader, mode, requiredClaims', async () => {
  const SECRET = 'kc-client-secret-9f2b7c41d8e6a3055b1c';
  const base = `issuer: 'https://sso.example.test/realms/acme', authorizedParty: 'luxel-app', jwksUrl: 'https://sso.example.test/certs'`;
  const cases: [string, string, RegExp, string?][] = [
    ['an entry of algorithms that is no algorithm', `{ mode: 'gateway-jwt', ${base}, algorithms: ['RS256', '${SECRET}'] }`, /"algorithms"/],
    // The same value assembled in a constant of the config module (not a literal in the list).
    ['an entry of algorithms held in a constant', `(() => { const fromSomewhere = ['${SECRET.slice(0, 12)}', '${SECRET.slice(12)}'].join(''); return { mode: 'gateway-jwt', ${base}, algorithms: ['RS256', fromSomewhere] }; })()`, /"algorithms"/],
    // The review's own example: the read of the environment is itself refused, before any rule of `identity`.
    ['an entry of algorithms read from the environment', `{ mode: 'gateway-jwt', ${base}, algorithms: ['RS256', process.env.LUXEL_TEST_OIDC_CLIENT_SECRET] }`, /process\.env/, 'LUXEL-E054'],
    ['algorithms: none', `{ mode: 'gateway-jwt', ${base}, algorithms: ['none'] }`, /"algorithms"/],
    ['algorithms: an HS* algorithm', `{ mode: 'gateway-jwt', ${base}, algorithms: ['RS256', 'HS256'] }`, /"algorithms"/],
    ['an empty algorithms list', `{ mode: 'gateway-jwt', ${base}, algorithms: [] }`, /"algorithms"/],
    ['a token header that is none of the three', `{ mode: 'gateway-jwt', ${base}, tokenHeader: '${SECRET}' }`, /"tokenHeader"/],
    ['a mode that is not gateway-jwt', `{ mode: '${SECRET}', ${base} }`, /"mode"/],
    ['a required claim that is no claim name', `{ mode: 'gateway-jwt', ${base}, requiredClaims: ['sub', '${SECRET} with spaces'] }`, /"requiredClaims"/],
    ['an issuer with spaces', `{ mode: 'gateway-jwt', issuer: 'issuer ${SECRET}', authorizedParty: 'luxel-app', jwksUrl: 'https://sso.example.test/certs' }`, /"issuer"/],
    ['neither audience nor authorizedParty', `{ mode: 'gateway-jwt', issuer: 'https://sso.example.test/realms/acme', jwksUrl: 'https://sso.example.test/certs' }`, /audience/],
    ['a number out of its range', `{ mode: 'gateway-jwt', ${base}, clockSkewSeconds: 86400 }`, /"clockSkewSeconds"/],
  ];
  const before = process.env['LUXEL_TEST_OIDC_CLIENT_SECRET'];
  process.env['LUXEL_TEST_OIDC_CLIENT_SECRET'] = SECRET;
  try {
    for (const [name, identity, field, code] of cases) {
      const { result, text, written } = await build(identity);
      assert.equal(result.ok, false, `${name}: the build is refused`);
      if (code) assert.ok(result.diagnostics.some((d) => d.code === code && field.test(d.message)), `${name}: ${code} (${text})`);
      else assert.ok(result.diagnostics.some((d) => d.code === 'LUXEL-E024' && /config\.identity/.test(d.message) && field.test(d.message)), `${name}: the diagnostic names the field (${text})`);
      assert.ok(!written.includes('luxel.config.json'), `${name}: no host config is written`);
      assert.equal(result.files.size, 0, `${name}: nothing is written at all`);
      assert.ok(!text.includes(SECRET), `${name}: the value is not in the diagnostic`);
      assert.ok(!JSON.stringify(result.diagnostics).includes(SECRET), `${name}: nor anywhere in the diagnostics`);
    }
  } finally {
    if (before === undefined) delete process.env['LUXEL_TEST_OIDC_CLIENT_SECRET'];
    else process.env['LUXEL_TEST_OIDC_CLIENT_SECRET'] = before;
  }
  // Control: every allowed algorithm, each token header and a claim name build, and are written as given.
  const ok = await build(`{ mode: 'gateway-jwt', ${base}, algorithms: ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512'], tokenHeader: 'x-forwarded-access-token', requiredClaims: ['sub', 'realm_access.roles'] }`);
  assert.equal(ok.result.ok, true, ok.text);
  const config = JSON.parse((ok.result.files.get('luxel.config.json') as Buffer).toString('utf8'));
  assert.deepEqual(config.identity.algorithms, ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512']);
  assert.equal(config.identity.tokenHeader, 'x-forwarded-access-token');
  for (const header of ['authorization', 'cf-access-jwt-assertion']) assert.equal((await build(`{ mode: 'gateway-jwt', ${base}, tokenHeader: '${header}' }`)).result.ok, true, header);
});

test('S1t: the build and the host apply one set of rules: whatever the host\'s parse refuses, the build refuses; what the build writes, the host accepts', async () => {
  const { checkIdentityConfig, IDENTITY_JWT_ALGORITHMS } = await import('@luxel-framework/check');
  const base = { mode: 'gateway-jwt', issuer: 'https://sso.example.test/realms/acme', authorizedParty: 'luxel-app', jwksUrl: 'https://sso.example.test/certs' };
  const literal = (value: unknown) => JSON.stringify(value);
  const variants: Record<string, unknown>[] = [
    { ...base },
    { ...base, algorithms: ['ES256'] },
    { ...base, algorithms: ['EdDSA'] },
    { ...base, algorithms: ['rs256'] },
    { ...base, tokenHeader: 'Authorization' },
    { ...base, tokenHeader: 'cf-access-jwt-assertion' },
    { ...base, requiredClaims: ['a b'] },
    { ...base, jwksCacheSeconds: 5 },
    { ...base, jwksMinRefreshSeconds: 0 },
    { ...base, audience: ['account', 'has space'] },
    { ...base, jwksUrl: 'http://keycloak.oauth.svc.cluster.local:8080/certs', jwksHttpInCluster: true },
    { ...base, jwksUrl: 'http://sso.example.test/certs', jwksHttpInCluster: true },
  ];
  for (const identity of variants) {
    let hostAccepts = true;
    try {
      checkIdentityConfig(identity, { production: false });
    } catch {
      hostAccepts = false;
    }
    const built = await build(literal(identity));
    assert.equal(built.result.ok, hostAccepts, `${literal(identity)}: the build ${hostAccepts ? 'accepts' : 'refuses'} what the host ${hostAccepts ? 'accepts' : 'refuses'} (${built.text})`);
    if (built.result.ok) {
      const written = JSON.parse((built.result.files.get('luxel.config.json') as Buffer).toString('utf8')).identity;
      assert.doesNotThrow(() => checkIdentityConfig(written, { production: false }), 'what was written passes the host\'s rules');
    }
  }
  assert.deepEqual([...IDENTITY_JWT_ALGORITHMS], ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512'], 'the one allowlist');
});

test('ninth set (stage S1-A, LUXEL-M001): a composite page with stream: true under gateway-jwt fails the build (LUXEL-E024 carrying LUXEL-M001, naming the page) and nothing is written; control: the same page without stream builds, and without identity the page builds', async () => {
  const id = identity('https://sso.example.test/certs');
  const withPage = (page: string, ident: string | undefined) =>
    build(ident ?? 'undefined', (config) => config.replace("views: {}, home: '/dom/home',", `views: {}, pages: { combined: ${page} }, home: '/dom/home',`));
  const refused = await withPage("{ title: 'Combined', contexts: ['home'], stream: true }", id);
  assert.equal(refused.result.ok, false, refused.text);
  assert.ok(refused.result.diagnostics.some((d) => d.code === 'LUXEL-E024' && /LUXEL-M001/.test(d.message) && /"stream": true on page "combined"/.test(d.message) && /stage S1-B/.test(d.message)), refused.text);
  assert.ok(!refused.written.includes('luxel.config.json'), 'no host config written');
  const fine = await withPage("{ title: 'Combined', contexts: ['home'] }", id);
  assert.equal(fine.result.ok, true, fine.text);
  const off = await withPage("{ title: 'Combined', contexts: ['home'], stream: false }", id);
  assert.equal(off.result.ok, true, off.text);
  const open = await withPage("{ title: 'Combined', contexts: ['home'], stream: true }", undefined);
  assert.equal(open.result.ok, true, `control: without gateway identity the matrix does not apply (${open.text})`);
});

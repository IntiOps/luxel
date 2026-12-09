// Sprint 13.5 (ADR-065 §24, class C; S1t): the rules of `identity` (identity.mode: "gateway-jwt"), in ONE place for
// `luxel build`, `luxel check` and luxel-host.
//
// `luxel build` copies `identity` into luxel.config.json, a build artifact. Whatever luxel-host would refuse at
// start must therefore be refused by the build, before anything is written: a value that is none of the allowed
// ones (an algorithm, a header name, a mode) can be anything, a secret included, and a build that wrote it would
// keep it. So the build runs these very rules on the copy it writes, and luxel-host runs them again at start. No
// message names a value: only the field and its rule. The free-text fields (issuer, audience, authorizedParty,
// jwksUrl, the claim names) are bounded, not closed: public names, and no rule here can tell a secret from a name.

/** The JWT signature algorithms luxel-host verifies. Asymmetric only: never "none", never HS*. */
export const IDENTITY_JWT_ALGORITHMS = Object.freeze(['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512'] as const);
export type IdentityJwtAlgorithm = (typeof IDENTITY_JWT_ALGORITHMS)[number];
/** The algorithms accepted when `algorithms` is left out. */
export const DEFAULT_IDENTITY_JWT_ALGORITHMS: readonly IdentityJwtAlgorithm[] = Object.freeze(['RS256', 'ES256'] as IdentityJwtAlgorithm[]);
export const isIdentityJwtAlgorithm = (value: unknown): value is IdentityJwtAlgorithm => typeof value === 'string' && (IDENTITY_JWT_ALGORITHMS as readonly string[]).includes(value);

/** The request headers a gateway may forward the token in. */
export const IDENTITY_TOKEN_HEADER_NAMES = Object.freeze(['authorization', 'x-forwarded-access-token', 'cf-access-jwt-assertion'] as const);
export type IdentityTokenHeaderName = (typeof IDENTITY_TOKEN_HEADER_NAMES)[number];

/** `identity` with its defaults applied and every list normalized. */
export interface CheckedIdentityConfig {
  mode: 'gateway-jwt';
  issuer: string;
  audience: readonly string[];
  authorizedParty: readonly string[];
  jwksUrl: string;
  algorithms: readonly IdentityJwtAlgorithm[];
  clockSkewSeconds: number;
  requiredClaims: readonly string[];
  tokenHeader: IdentityTokenHeaderName;
  jwksCacheSeconds: number;
  jwksMinRefreshSeconds: number;
  jwksHttpInCluster: boolean;
  /** Sprint 12.6 E5 (item 19): the gateway's own sign-out path, when given (see `isGatewaySignOutPath`). */
  signOutPath?: string;
}

/** Every field `identity` may have. */
export const IDENTITY_CONFIG_FIELDS: readonly string[] = Object.freeze(['mode', 'issuer', 'audience', 'authorizedParty', 'jwksUrl', 'algorithms', 'clockSkewSeconds', 'requiredClaims', 'tokenHeader', 'jwksCacheSeconds', 'jwksMinRefreshSeconds', 'jwksHttpInCluster', 'signOutPath']);
const FIELDS = new Set(IDENTITY_CONFIG_FIELDS);
/** A Kubernetes service name: DNS labels ending in ".svc" or ".svc.cluster.local" (never a public name). */
const IN_CLUSTER_HOST = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+svc(\.cluster\.local)?$/;
const PRINTABLE = /^[\x21-\x7e]+$/;
/**
 * S1u: the authority of a URL as it is WRITTEN (what stands between the scheme and the path), read the way a URL
 * parser reads it: tabs and line breaks are dropped, leading spaces and control characters too.
 */
const writtenAuthority = (value: string): string => {
  const read = value.replace(/[\t\n\r]/g, '');
  let from = 0;
  while (from < read.length && read.charCodeAt(from) <= 0x20) from += 1;
  return /^[A-Za-z][A-Za-z0-9+.-]*:[\\/]*([^\\/?#]*)/.exec(read.slice(from))?.[1] ?? '';
};
/**
 * S1u: a URL's delimiters of a query, a fragment or credentials, looked for in the value as it is written. The
 * build keeps the written value, and the parsed parts say nothing of an EMPTY one ("https://idp.example/?", "…/#",
 * "https://@idp.example/": `search`, `hash` and `username` are all empty there).
 */
const writtenDelimiters = (value: string, url: URL): { query: boolean; fragment: boolean; credentials: boolean } => ({
  query: value.includes('?'),
  fragment: value.includes('#'),
  credentials: url.host !== '' && writtenAuthority(value).includes('@'),
});
/** S1 review rounds 7 and 9: a value that parses as a URL with a user name, a password, a query or a fragment. */
const urlWithSecretParts = (value: string): boolean => {
  try {
    const url = new URL(value);
    if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') return true;
    const written = writtenDelimiters(value, url);
    return written.query || written.fragment || written.credentials;
  } catch {
    return false;
  }
};
const CLAIM_NAME = /^[A-Za-z0-9_:.\-/]{1,128}$/;

/**
 * Sprint 12.6 E5 (item 19): the grammar of the gateway's sign-out path (`identity.signOutPath`), where the answer to a
 * `<Logout>` form redirects after luxel-host ended its own session: Envoy Gateway's `logoutPath`, oauth2-proxy's
 * `/oauth2/sign_out`, Cloudflare Access's `/cdn-cgi/access/logout`. One absolute path of THIS origin (the page's
 * `form-action 'self'` covers it): segments of unreserved characters, none empty, none starting with a dot (so no
 * "." or ".."), at most 256 characters. No scheme, no host ("//", "/\\"), no query, no fragment, no encoding, nothing
 * of the framework's own routes (`/_luxel/…`). The value goes into `Location` as it is: the one definition, used by
 * the build, luxel-host and `createGateway`.
 */
export function isGatewaySignOutPath(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 256 && /^(?:\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)+$/.test(value) && !/^\/_luxel(?:\/|$)/.test(value);
}

/**
 * Checks `identity` and gives it back with its defaults. Throws an Error that names the field and the rule, never
 * a value (so a refusal prints nothing of the configuration). `production`: an http `jwksUrl` is then accepted
 * only as an in-cluster service address (`jwksHttpInCluster`); `luxel build` does not know where its build will
 * run and asks with `production: false`, luxel-host asks again at start with its own environment.
 */
export function checkIdentityConfig(value: unknown, env: { production: boolean }): CheckedIdentityConfig {
  const fail = (message: string): never => {
    throw new Error(`identity: ${message}`);
  };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('must be an object');
  const v = value as Record<string, unknown>;
  for (const key of Object.keys(v)) if (!FIELDS.has(key)) fail(`unknown field "${key.slice(0, 64)}"`);
  // S1 review round 6: a field given as null is not a field left out (no default stands in for it). An
  // undefined field is a field left out (a spread of an optional value gives one).
  for (const key of Object.keys(v)) if (v[key] === null) fail(`"${key}" is null: leave it out for its default`);
  if (v['mode'] !== 'gateway-jwt') fail('"mode" must be "gateway-jwt"');
  const issuer = v['issuer'];
  if (typeof issuer !== 'string' || issuer.length > 2048 || !PRINTABLE.test(issuer)) fail('"issuer" must be a non-empty string without spaces (at most 2048 characters)');
  // S1 review round 7: an issuer in the shape of a URL carries no credentials, query or fragment (an OIDC issuer
  // has none, and the value is written into the build).
  if (urlWithSecretParts(issuer as string)) fail('"issuer" must not carry credentials, a query or a fragment');
  const list = (name: string): string[] => {
    const raw = v[name];
    if (raw === undefined) return [];
    const items = typeof raw === 'string' ? [raw] : raw;
    if (!Array.isArray(items) || items.length === 0 || items.length > 16 || !items.every((s) => typeof s === 'string' && s.length <= 256 && PRINTABLE.test(s))) {
      fail(`"${name}" must be a string or a list of 1 to 16 strings without spaces (at most 256 characters each)`);
    }
    // S1 review round 9: nor a query or a fragment (a key put there would be written into the build).
    if ((items as string[]).some(urlWithSecretParts)) fail(`"${name}" must not carry credentials, a query or a fragment`);
    return [...new Set(items as string[])];
  };
  const audience = list('audience');
  const authorizedParty = list('authorizedParty');
  if (audience.length === 0 && authorizedParty.length === 0) fail('at least one of "audience" and "authorizedParty" is required (a token of another client of the same provider must not be accepted)');
  const jwksUrl = v['jwksUrl'];
  let url: URL | null = null;
  try {
    url = typeof jwksUrl === 'string' && jwksUrl.length <= 2048 ? new URL(jwksUrl) : null;
  } catch {
    url = null;
  }
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return fail('"jwksUrl" must be an http(s) URL');
  // S1u: the parsed parts and the value as written (an empty "?", "#" or "@" is written into the build all the same).
  const written = writtenDelimiters(jwksUrl as string, url);
  if (url.username || url.password || written.credentials) fail('"jwksUrl" must not carry credentials');
  if (url.hash || written.fragment) fail('"jwksUrl" must not have a fragment');
  if (url.search || written.query) fail('"jwksUrl" must not have a query (a credential there would be kept in the build and in logs)');
  const inCluster = v['jwksHttpInCluster'] ?? false;
  if (typeof inCluster !== 'boolean') fail('"jwksHttpInCluster" must be true or false');
  if (inCluster === true && ((url as URL).protocol !== 'http:' || !IN_CLUSTER_HOST.test((url as URL).hostname))) fail('"jwksHttpInCluster" is only for an http "jwksUrl" whose host is a cluster service name (ending in ".svc" or ".svc.cluster.local")');
  if (env.production && url.protocol !== 'https:' && inCluster !== true) fail('"jwksUrl" must be https in production (whoever can change the key set can sign in as anyone); an in-cluster service address needs "jwksHttpInCluster": true');
  const algorithms = v['algorithms'] === undefined ? [...DEFAULT_IDENTITY_JWT_ALGORITHMS] : v['algorithms'];
  if (!Array.isArray(algorithms) || algorithms.length === 0 || algorithms.length > 9) fail('"algorithms" must be a non-empty list');
  for (const alg of algorithms as unknown[]) {
    if (typeof alg === 'string' && (alg.toLowerCase() === 'none' || /^HS/i.test(alg))) fail('"algorithms" may never hold "none" or an HS* algorithm');
    if (!isIdentityJwtAlgorithm(alg)) fail('"algorithms" holds an algorithm that is not one of RS256, RS384, RS512, PS256, PS384, PS512, ES256, ES384, ES512');
  }
  const integer = (name: string, fallback: number, min: number, max: number): number => {
    const n = v[name] ?? fallback;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) fail(`"${name}" must be an integer in [${min}, ${max}]`);
    return n as number;
  };
  const requiredClaims = v['requiredClaims'] ?? [];
  if (!Array.isArray(requiredClaims) || requiredClaims.length > 32 || !requiredClaims.every((c) => typeof c === 'string' && CLAIM_NAME.test(c))) fail('"requiredClaims" must be a list of at most 32 claim names');
  const tokenHeader = v['tokenHeader'] ?? 'authorization';
  if (!IDENTITY_TOKEN_HEADER_NAMES.includes(tokenHeader as IdentityTokenHeaderName)) fail(`"tokenHeader" must be one of ${IDENTITY_TOKEN_HEADER_NAMES.join(', ')}`);
  const signOutPath = v['signOutPath'];
  if (signOutPath !== undefined && !isGatewaySignOutPath(signOutPath)) fail('"signOutPath" must be one absolute path of this origin (the address where the gateway signs out): no scheme, host, query, fragment, encoding, empty or dot segment, nor a path of the framework\'s own routes; at most 256 characters');
  const clockSkewSeconds = integer('clockSkewSeconds', 30, 0, 300);
  const jwksCacheSeconds = integer('jwksCacheSeconds', 600, 60, 86_400);
  const jwksMinRefreshSeconds = integer('jwksMinRefreshSeconds', 30, 1, 3_600);
  if (jwksMinRefreshSeconds > jwksCacheSeconds) fail('"jwksMinRefreshSeconds" must be less than or equal to "jwksCacheSeconds"');
  return Object.freeze({
    mode: 'gateway-jwt' as const,
    issuer: issuer as string,
    audience: Object.freeze(audience),
    authorizedParty: Object.freeze(authorizedParty),
    jwksUrl: (url as URL).href,
    algorithms: Object.freeze([...new Set(algorithms as IdentityJwtAlgorithm[])]),
    clockSkewSeconds,
    requiredClaims: Object.freeze([...(requiredClaims as string[])]),
    tokenHeader: tokenHeader as IdentityTokenHeaderName,
    jwksCacheSeconds,
    jwksMinRefreshSeconds,
    jwksHttpInCluster: inCluster as boolean,
    ...(signOutPath === undefined ? {} : { signOutPath: signOutPath as string }),
  });
}

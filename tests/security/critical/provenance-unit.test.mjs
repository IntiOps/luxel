// Sprint 11 (H-MUTATION): provenance.ts, function by function: canonical JSON, keys, signatures,
// the build digest, owned files, the SBOM, and both checks (build files; served bytes).
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  buildDigest,
  canonicalJson,
  checkBuildFiles,
  checkProvenance,
  checkServed,
  ownedFiles,
  PROVENANCE_FILE,
  parseProvenanceKeys,
  parseSigningKey,
  SIGNATURE_FILE,
  sbomFromLock,
  sha256,
  snapshotTree,
  signProvenance,
  verifySignature,
} from '../../../packages/gateway/dist/src/provenance.js';

const pair = (kid = 'k1') => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { signing: `${kid}:${privateKey.export({ format: 'jwk' }).d}`, provenance: `${kid}:${publicKey.export({ format: 'jwk' }).x}` };
};

test('canonical JSON: sorted keys, no spaces, undefined dropped, arrays kept in order', () => {
  assert.equal(canonicalJson({ b: 1, a: [3, { d: 1, c: undefined, e: 'x' }], c: null }), '{"a":[3,{"d":1,"e":"x"}],"b":1,"c":null}');
  assert.equal(canonicalJson('s'), '"s"');
  assert.equal(canonicalJson([]), '[]');
  assert.equal(canonicalJson({}), '{}');
  assert.equal(canonicalJson({ B: 1, a: 2, _: 3 }), '{"B":1,"_":3,"a":2}');
  assert.equal(sha256('abc'), `sha256-${createHash('sha256').update('abc').digest('base64')}`);
});

test('keys: formats, lengths, duplicates; the signing key derives its public key', () => {
  const p = pair();
  const keys = parseProvenanceKeys(p.provenance);
  assert.deepEqual(keys.map((k) => k.kid), ['k1']);
  assert.throws(() => parseProvenanceKeys(undefined), /LUXEL_PROVENANCE_KEYS is not set/);
  assert.throws(() => parseProvenanceKeys(''), /LUXEL_PROVENANCE_KEYS is not set/);
  assert.throws(() => parseProvenanceKeys(`bad id:${p.provenance.split(':')[1]}`), /invalid provenance key id/);
  assert.throws(() => parseProvenanceKeys(`k:${Buffer.alloc(31).toString('base64url')}`), /provenance key "k" must be 32 bytes/);
  assert.throws(() => parseProvenanceKeys(`${p.provenance},${p.provenance}`), /duplicate provenance key id/);
  assert.equal(parseProvenanceKeys(`${p.provenance},${pair('k2').provenance}`).length, 2);
  const s = parseSigningKey(p.signing);
  assert.equal(s.kid, 'k1');
  assert.equal(s.publicKey, p.provenance.split(':')[1]);
  assert.throws(() => parseSigningKey(undefined), /LUXEL_SIGNING_KEY is not set/);
  assert.throws(() => parseSigningKey(`k1:${Buffer.alloc(33).toString('base64url')}`), /signing key "k1" must be 32 bytes/);
  assert.throws(() => parseSigningKey(`:${Buffer.alloc(32).toString('base64url')}`), /invalid signing key id/);
});

test('signatures: verify with the right key only; every malformed file has its reason', () => {
  const p = pair();
  const other = pair('k2');
  const bytes = Buffer.from('{"a":1}\n');
  const sig = signProvenance(bytes, parseSigningKey(p.signing));
  assert.match(sig.toString(), /^\{"alg":"ed25519","kid":"k1","sig":"[A-Za-z0-9_-]{86}"\}\n$/);
  assert.deepEqual(verifySignature(bytes, sig, parseProvenanceKeys(p.provenance)), { ok: true, kid: 'k1' });
  assert.deepEqual(verifySignature(Buffer.from('{"a":2}\n'), sig, parseProvenanceKeys(p.provenance)), { ok: false, reason: 'the provenance signature does not verify' });
  assert.deepEqual(verifySignature(bytes, sig, parseProvenanceKeys(other.provenance)), { ok: false, reason: 'the build is signed by key "k1", which is not in LUXEL_PROVENANCE_KEYS' });
  const sameKid = parseProvenanceKeys(`k1:${other.provenance.split(':')[1]}`);
  assert.equal(verifySignature(bytes, sig, sameKid).reason, 'the provenance signature does not verify');
  assert.deepEqual(verifySignature(bytes, Buffer.from('{'), sameKid), { ok: false, reason: 'the signature file is not valid JSON' });
  for (const bad of [{}, { alg: 'rsa', kid: 'k1', sig: 'x' }, { alg: 'ed25519', kid: 1, sig: 'x' }, { alg: 'ed25519', kid: 'k1' }]) assert.deepEqual(verifySignature(bytes, Buffer.from(JSON.stringify(bad)), sameKid), { ok: false, reason: 'the signature file is malformed' }, JSON.stringify(bad));
  assert.match(verifySignature(bytes, Buffer.from(JSON.stringify({ alg: 'ed25519', kid: 'bad kid!', sig: 'x' })), sameKid).reason, /signed by key "\?"/, 'an unsafe key id is not echoed');
  const short = JSON.parse(sig.toString());
  short.sig = short.sig.slice(0, 80);
  assert.equal(verifySignature(bytes, Buffer.from(JSON.stringify(short)), parseProvenanceKeys(p.provenance)).reason, 'the provenance signature does not verify');
});

function build({ files = {}, served = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'luxel-prov-'));
  for (const d of ['manifests', 'pages', 'assets', '.luxel']) mkdirSync(join(dir, d), { recursive: true });
  const all = { 'luxel.config.json': '{}', 'manifests/a.json': '{"m":1}', 'pages/a.html': '<p></p>', 'assets/a.css': 'p{}', '.luxel/events.mjs': '//', ...files };
  for (const [f, body] of Object.entries(all)) writeFileSync(join(dir, f), body);
  writeFileSync(join(dir, '.luxel', 'build.json'), '{"files":{}}');
  mkdirSync(join(dir, 'server'), { recursive: true });
  writeFileSync(join(dir, 'server', 'b.mjs'), 'export const b = 1;');
  const provenance = { format: 'luxel-provenance/2', tree: snapshotTree(dir), compiler: '0', vsa: '0.9.0', runtime: { version: '0', modules: {} }, files: Object.fromEntries(Object.entries(all).map(([f, b]) => [f, sha256(b)])), served, server: { 'server/b.mjs': sha256('export const b = 1;') }, sbom: { bomFormat: 'CycloneDX', specVersion: '1.5', version: 1, components: [] } };
  return { dir, provenance, remove: () => rmSync(dir, { recursive: true, force: true }) };
}
const sign = (dir, provenance, p) => {
  const bytes = Buffer.from(`${canonicalJson(provenance)}\n`);
  writeFileSync(join(dir, PROVENANCE_FILE), bytes);
  writeFileSync(join(dir, SIGNATURE_FILE), signProvenance(bytes, parseSigningKey(p.signing)));
  return createHash('sha256').update(bytes).digest('hex');
};

test('build files: unsigned, signed, changed, missing, added; the digest', () => {
  const p = pair();
  const keys = parseProvenanceKeys(p.provenance);
  const b = build();
  try {
    assert.equal(buildDigest(b.dir), createHash('sha256').update('{"files":{}}').digest('hex'), 'unsigned: the digest of build.json');
    assert.deepEqual(checkBuildFiles(b.dir, keys), { problems: ['the build has no signed provenance (run `luxel sign`)'] });
    const digest = sign(b.dir, b.provenance, p);
    assert.equal(buildDigest(b.dir), digest, 'signed: the digest of provenance.json');
    const clean = checkBuildFiles(b.dir, keys);
    assert.deepEqual(clean.problems, []);
    assert.equal(clean.digest, digest);
    assert.equal(clean.provenance.format, 'luxel-provenance/2');
    assert.deepEqual(ownedFiles(b.dir), ['.luxel/build.json', '.luxel/events.mjs', '.luxel/provenance.json', '.luxel/provenance.sig', 'assets/a.css', 'luxel.config.json', 'manifests/a.json', 'pages/a.html']);
    writeFileSync(join(b.dir, 'assets', 'a.css'), 'p{color:red}');
    rmSync(join(b.dir, 'pages', 'a.html'));
    mkdirSync(join(b.dir, 'assets', 'deep'));
    writeFileSync(join(b.dir, 'assets', 'deep', 'x.js'), 'x');
    writeFileSync(join(b.dir, 'server', 'b.mjs'), 'export const b = 2;');
    assert.deepEqual(checkBuildFiles(b.dir, keys).problems, ['build file changed: assets/a.css', 'build file missing: pages/a.html', 'server file changed: server/b.mjs', 'build file added: assets/deep', 'build file added: assets/deep/x.js']);
    rmSync(join(b.dir, 'server', 'b.mjs'));
    assert.ok(checkBuildFiles(b.dir, keys).problems.includes('server file missing: server/b.mjs'));
    assert.equal(checkBuildFiles(b.dir, parseProvenanceKeys(pair('zz').provenance)).problems[0], 'the build is signed by key "k1", which is not in LUXEL_PROVENANCE_KEYS');
    writeFileSync(join(b.dir, PROVENANCE_FILE), 'not json');
    writeFileSync(join(b.dir, SIGNATURE_FILE), signProvenance(Buffer.from('not json'), parseSigningKey(p.signing)));
    assert.deepEqual(checkBuildFiles(b.dir, keys), { problems: ['the provenance is not valid JSON'] });
    for (const bad of [{ format: 'other', files: {}, served: {}, server: {} }, { format: 'luxel-provenance/2', tree: b.provenance.tree, served: {}, server: {} }, { format: 'luxel-provenance/2', tree: b.provenance.tree, files: {}, server: {} }, { format: 'luxel-provenance/2', tree: b.provenance.tree, files: {}, served: {} }]) {
      const bytes = Buffer.from(JSON.stringify(bad));
      writeFileSync(join(b.dir, PROVENANCE_FILE), bytes);
      writeFileSync(join(b.dir, SIGNATURE_FILE), signProvenance(bytes, parseSigningKey(p.signing)));
      assert.deepEqual(checkBuildFiles(b.dir, keys), { problems: ['unknown provenance format'] }, JSON.stringify(bad));
    }
  } finally {
    b.remove();
  }
  const empty = mkdtempSync(join(tmpdir(), 'luxel-prov-'));
  assert.equal(buildDigest(empty), 'unbuilt');
  assert.deepEqual(ownedFiles(empty), []);
  rmSync(empty, { recursive: true });
});

test('served bytes: missing, changed, added, both ways; checkProvenance joins both checks', () => {
  const provenance = { served: { '/a': 'sha256-A', '/b': 'sha256-B' } };
  assert.deepEqual(checkServed(provenance, { '/a': 'sha256-A', '/b': 'sha256-B' }), []);
  assert.deepEqual(checkServed(provenance, { '/a': 'sha256-X', '/c': 'sha256-C' }), ['served file changed: /a', 'served file missing: /b', 'served file added: /c']);
  const p = pair();
  const b = build({ served: { '/a': 'sha256-A' } });
  try {
    sign(b.dir, b.provenance, p);
    const keys = parseProvenanceKeys(p.provenance);
    assert.deepEqual(checkProvenance(b.dir, keys, { '/a': 'sha256-A' }).problems, []);
    assert.deepEqual(checkProvenance(b.dir, keys, { '/a': 'sha256-Z' }).problems, ['served file changed: /a']);
    assert.match(checkProvenance(b.dir, keys, {}).digest, /^[0-9a-f]{64}$/);
    rmSync(join(b.dir, SIGNATURE_FILE));
    assert.deepEqual(checkProvenance(b.dir, keys, {}), { problems: ['the build has no signed provenance (run `luxel sign`)'] });
  } finally {
    b.remove();
  }
});

test('SBOM: from the lockfile, links and the root left out, hashes in hex, sorted and unique', () => {
  const dir = mkdtempSync(join(tmpdir(), 'luxel-sbom-'));
  try {
    const lock = join(dir, 'package-lock.json');
    const integrity = `sha512-${Buffer.alloc(64, 1).toString('base64')}`;
    writeFileSync(lock, JSON.stringify({ packages: { '': { name: 'app' }, 'node_modules/b': { version: '2.0.0', integrity }, 'node_modules/@s/a': { version: '1.0.0' }, 'node_modules/x/node_modules/b': { version: '2.0.0', integrity }, 'node_modules/linked': { link: true, version: '9' }, 'node_modules/nover': {}, 'packages/p': { version: '1' } } }));
    const sbom = sbomFromLock(lock);
    assert.deepEqual(sbom, {
      bomFormat: 'CycloneDX',
      specVersion: '1.5',
      version: 1,
      components: [
        { type: 'library', name: '@s/a', version: '1.0.0', purl: 'pkg:npm/%40s/a@1.0.0' },
        { type: 'library', name: 'b', version: '2.0.0', purl: 'pkg:npm/b@2.0.0', hashes: [{ alg: 'SHA-512', content: Buffer.alloc(64, 1).toString('hex') }] },
      ],
    });
    assert.deepEqual(sbomFromLock(join(dir, 'missing.json')).components, []);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('the gaps the first mutation run showed: keys with spaces, integrity anchors', () => {
  const p = pair();
  const [kid, x] = p.provenance.split(':');
  assert.deepEqual(parseProvenanceKeys(` ${kid} : ${x} `).map((k) => k.kid), ['k1']);
  const [skid, d] = p.signing.split(':');
  assert.equal(parseSigningKey(` ${skid} : ${d} `).publicKey, x);
  const dir = mkdtempSync(join(tmpdir(), 'luxel-sbom-'));
  try {
    const lock = join(dir, 'package-lock.json');
    writeFileSync(lock, JSON.stringify({ packages: { 'node_modules/a': { version: '1.0.0', integrity: `xsha512-${Buffer.alloc(64).toString('base64')}` }, 'node_modules/b': { version: '1.0.0', integrity: 'md5-AAAA' } } }));
    assert.deepEqual(sbomFromLock(lock).components.map((c) => c.hashes), [undefined, undefined], 'only a well-formed integrity becomes a hash');
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('ordering from reversed input: canonical JSON keys at every depth, SBOM components by purl', () => {
  assert.equal(canonicalJson({ c: 1, b: { z: 1, y: [{ q: 1, p: 2 }] }, a: 3 }), '{"a":3,"b":{"y":[{"p":2,"q":1}],"z":1},"c":1}');
  assert.equal(canonicalJson({ b: 1, a: 1, B: 1, aa: 1 }), '{"B":1,"a":1,"aa":1,"b":1}', 'code-unit order');
  const dir = mkdtempSync(join(tmpdir(), 'luxel-sbom-'));
  try {
    const lock = join(dir, 'package-lock.json');
    const integrity = `sha512-${Buffer.alloc(64, 1).toString('base64')}`;
    writeFileSync(lock, JSON.stringify({ packages: { '': { name: 'root' }, 'node_modules/zeta': { version: '1.0.0', integrity }, 'node_modules/@scope/mid': { version: '2.0.0', integrity }, 'node_modules/alpha': { version: '3.0.0', integrity } } }));
    assert.deepEqual(sbomFromLock(lock).components.map((c) => c.purl), ['pkg:npm/%40scope/mid@2.0.0', 'pkg:npm/alpha@3.0.0', 'pkg:npm/zeta@1.0.0']);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

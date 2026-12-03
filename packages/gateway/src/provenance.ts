// Sprint 11 (H-PROVENANCE, ADR-048): what was built is what is served.
//
// `luxel sign` writes, next to the build, a provenance manifest and its ed25519 signature:
//
//   <outDir>/.luxel/provenance.json   canonical JSON (sorted keys, no spaces), see `Provenance`
//   <outDir>/.luxel/provenance.sig    {"alg":"ed25519","kid":"…","sig":"<base64url>"}
//
// The manifest names every build output (outDir-relative path → sha256), every byte the host
// serves (URL → sha256: runtime modules, templates, slot maps, stylesheets, manifests as served,
// and the static pages filled at start-up), the compiler, protocol and runtime versions, and the
// app's dependencies (name, version, integrity) as a CycloneDX SBOM. It holds no data and no secret.
//
// luxel-host, with LUXEL_ENV=production, refuses to start unless the signature verifies with one of
// LUXEL_PROVENANCE_KEYS and every file matches: a changed, missing or added build file, a runtime
// module that differs, or a static page that fills differently all stop it. The build digest
// (sha256 of provenance.json) also enters every view and form token's MAC, and is what a
// revocation names (incident-response.md).
import { createHash, createPrivateKey, createPublicKey, sign as edSign, verify as edVerify, type KeyObject } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

export const PROVENANCE_FILE = '.luxel/provenance.json';
export const SIGNATURE_FILE = '.luxel/provenance.sig';
/** Build outputs that describe the build and are not themselves listed in it. */
const SELF = new Set(['.luxel/build.json', PROVENANCE_FILE, SIGNATURE_FILE]);
/** The directories and files the compiler owns inside outDir (build.ts OWNED). */
const OWNED_DIRS = ['manifests', 'pages', 'assets', '.luxel'];
const OWNED_FILES = ['luxel.config.json'];

export interface SbomComponent {
  type: 'library';
  name: string;
  version: string;
  purl: string;
  hashes?: { alg: 'SHA-512' | 'SHA-384' | 'SHA-256' | 'SHA-1'; content: string }[];
}

export interface Provenance {
  format: 'luxel-provenance/1';
  compiler: string;
  vsa: string;
  runtime: { version: string; modules: Record<string, string> };
  /** outDir-relative build output → `sha256-<base64>` (from .luxel/build.json, checked on disk). */
  files: Record<string, string>;
  /** URL (or `static:<variant>/<view>`) → `sha256-<base64>` of the exact bytes the host serves. */
  served: Record<string, string>;
  /**
   * Sprint 11 (red team RT-8): the app's own server code the host runs (the bindings module and every
   * local module it and the handlers import), path relative to the build directory → sha256.
   */
  server: Record<string, string>;
  /**
   * Sprint 12 (SEC-S12): every file of the installed production dependencies of the app and of
   * luxel-host (one of them), `<name>@<version>/<path>` → sha256. Checked at host start in production.
   */
  dependencies?: Record<string, string>;
  /** CycloneDX 1.5 (no timestamp and no serial number: the same build gives the same bytes). */
  sbom: { bomFormat: 'CycloneDX'; specVersion: '1.5'; version: 1; components: SbomComponent[] };
}

export interface ProvenanceKey {
  kid: string;
  key: KeyObject;
}

const KID = /^[A-Za-z0-9_-]{1,16}$/;
export const sha256 = (body: Buffer | string): string => `sha256-${createHash('sha256').update(body).digest('base64')}`;

/** JSON with sorted keys and no spaces: the bytes that are hashed and signed. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

const keyPart = (spec: string, what: string): { kid: string; raw: Buffer } => {
  const at = spec.indexOf(':');
  const kid = spec.slice(0, at).trim();
  if (at < 1 || !KID.test(kid)) throw new Error(`invalid ${what} key id`);
  const raw = Buffer.from(spec.slice(at + 1).trim(), 'base64url');
  if (raw.length !== 32) throw new Error(`${what} key "${kid}" must be 32 bytes (base64url)`);
  return { kid, raw };
};

/** LUXEL_PROVENANCE_KEYS: "kid:<base64url public key>[,…]" (32-byte ed25519 public keys). */
export function parseProvenanceKeys(spec: string | undefined): ProvenanceKey[] {
  if (!spec) throw new Error('LUXEL_PROVENANCE_KEYS is not set');
  const keys = spec.split(',').map((part) => {
    const { kid, raw } = keyPart(part, 'provenance');
    return { kid, key: createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') }, format: 'jwk' }) };
  });
  if (new Set(keys.map((k) => k.kid)).size !== keys.length) throw new Error('duplicate provenance key id');
  return keys;
}

/** LUXEL_SIGNING_KEY: "kid:<base64url 32-byte ed25519 seed>" (kept out of the repository). */
export function parseSigningKey(spec: string | undefined): { kid: string; key: KeyObject; publicKey: string } {
  if (!spec) throw new Error('LUXEL_SIGNING_KEY is not set (kid:<base64url seed>; `luxel keygen` makes one)');
  const { kid, raw } = keyPart(spec, 'signing');
  // PKCS#8 prefix of an ed25519 private key, followed by the 32-byte seed.
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), raw]);
  const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  const jwk = createPublicKey(key).export({ format: 'jwk' }) as { x: string };
  return { kid, key, publicKey: jwk.x };
}

export function signProvenance(bytes: Buffer, signing: { kid: string; key: KeyObject }): Buffer {
  const sig = edSign(null, bytes, signing.key).toString('base64url');
  return Buffer.from(`${canonicalJson({ alg: 'ed25519', kid: signing.kid, sig })}\n`);
}

export function verifySignature(bytes: Buffer, signature: Buffer, keys: readonly ProvenanceKey[]): { ok: true; kid: string } | { ok: false; reason: string } {
  let parsed: { alg?: unknown; kid?: unknown; sig?: unknown };
  try {
    parsed = JSON.parse(signature.toString('utf8'));
  } catch {
    return { ok: false, reason: 'the signature file is not valid JSON' };
  }
  if (parsed.alg !== 'ed25519' || typeof parsed.kid !== 'string' || typeof parsed.sig !== 'string') return { ok: false, reason: 'the signature file is malformed' };
  const key = keys.find((k) => k.kid === parsed.kid);
  if (!key) return { ok: false, reason: `the build is signed by key "${KID.test(parsed.kid) ? parsed.kid : '?'}", which is not in LUXEL_PROVENANCE_KEYS` };
  const sig = Buffer.from(parsed.sig, 'base64url');
  return sig.length === 64 && edVerify(null, bytes, key.key, sig) ? { ok: true, kid: key.kid } : { ok: false, reason: 'the provenance signature does not verify' };
}

/** The build digest: sha256 of provenance.json (or of build.json for an unsigned build), hex. */
export function buildDigest(dir: string): string {
  const signed = join(dir, PROVENANCE_FILE);
  const file = existsSync(signed) ? signed : join(dir, '.luxel', 'build.json');
  return existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : 'unbuilt';
}

function walk(dir: string, root: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, root, out);
    else out.push(relative(root, full).split(sep).join('/'));
  }
}

/** Every file in the outputs the compiler owns, as outDir-relative POSIX paths. */
export function ownedFiles(dir: string): string[] {
  const out: string[] = [];
  for (const d of OWNED_DIRS) walk(join(dir, d), dir, out);
  for (const f of OWNED_FILES) if (existsSync(join(dir, f))) out.push(f);
  return out.sort();
}

/** The app's dependencies from its package-lock.json (name, version, integrity), sorted. */
export function sbomFromLock(lockPath: string): Provenance['sbom'] {
  const components: SbomComponent[] = [];
  if (existsSync(lockPath)) {
    const lock = JSON.parse(readFileSync(lockPath, 'utf8')) as { packages?: Record<string, { version?: string; integrity?: string; link?: boolean; dev?: boolean }> };
    for (const [path, info] of Object.entries(lock.packages ?? {})) {
      if (!path.startsWith('node_modules/') || info.link || !info.version) continue;
      const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
      const component: SbomComponent = { type: 'library', name, version: info.version, purl: `pkg:npm/${name.replace('@', '%40')}@${info.version}` };
      const m = /^(sha512|sha384|sha256|sha1)-(.+)$/.exec(info.integrity ?? '');
      if (m) component.hashes = [{ alg: (m[1] as string).toUpperCase().replace('SHA', 'SHA-') as 'SHA-512', content: Buffer.from(m[2] as string, 'base64').toString('hex') }];
      components.push(component);
    }
  }
  const unique = [...new Map(components.map((c) => [c.purl, c])).values()];
  unique.sort((a, b) => (a.purl < b.purl ? -1 : a.purl > b.purl ? 1 : 0));
  return { bomFormat: 'CycloneDX', specVersion: '1.5', version: 1, components: unique };
}

/**
 * Step 1, before anything of the build is loaded or run: the signature, then every build file
 * (changed, missing or added). Returns the problems and, when the signature verifies, the
 * provenance and the build digest. Never names a key or a file's content.
 */
export function checkBuildFiles(dir: string, keys: readonly ProvenanceKey[]): { problems: string[]; provenance?: Provenance; digest?: string } {
  const problems: string[] = [];
  const manifestPath = join(dir, PROVENANCE_FILE);
  const sigPath = join(dir, SIGNATURE_FILE);
  if (!existsSync(manifestPath) || !existsSync(sigPath)) return { problems: ['the build has no signed provenance (run `luxel sign`)'] };
  const bytes = readFileSync(manifestPath);
  const signature = verifySignature(bytes, readFileSync(sigPath), keys);
  if (!signature.ok) return { problems: [signature.reason] };
  let provenance: Provenance;
  try {
    provenance = JSON.parse(bytes.toString('utf8')) as Provenance;
  } catch {
    return { problems: ['the provenance is not valid JSON'] };
  }
  if (provenance.format !== 'luxel-provenance/1' || !provenance.files || !provenance.served || !provenance.server) return { problems: ['unknown provenance format'] };
  const listed = new Set(Object.keys(provenance.files));
  for (const [file, hash] of Object.entries(provenance.files)) {
    const path = join(dir, file);
    if (!existsSync(path)) problems.push(`build file missing: ${file}`);
    else if (sha256(readFileSync(path)) !== hash) problems.push(`build file changed: ${file}`);
  }
  for (const file of ownedFiles(dir)) if (!listed.has(file) && !SELF.has(file)) problems.push(`build file added: ${file}`);
  // Sprint 11 (red team RT-8): the app's server code, checked before the host imports any of it.
  for (const [file, hash] of Object.entries(provenance.server)) {
    const path = join(dir, file);
    if (!existsSync(path)) problems.push(`server file missing: ${file}`);
    else if (sha256(readFileSync(path)) !== hash) problems.push(`server file changed: ${file}`);
  }
  return { problems, provenance, digest: createHash('sha256').update(bytes).digest('hex') };
}

/** Step 2, once the host has computed what it will serve: every URL and its bytes, exactly. */
export function checkServed(provenance: Provenance, served: Record<string, string>): string[] {
  const problems: string[] = [];
  for (const [url, hash] of Object.entries(provenance.served)) {
    if (!(url in served)) problems.push(`served file missing: ${url}`);
    else if (served[url] !== hash) problems.push(`served file changed: ${url}`);
  }
  for (const url of Object.keys(served)) if (!(url in provenance.served)) problems.push(`served file added: ${url}`);
  return problems;
}

/** Both steps (luxel verify). */
export function checkProvenance(dir: string, keys: readonly ProvenanceKey[], served: Record<string, string>): { problems: string[]; digest?: string } {
  const files = checkBuildFiles(dir, keys);
  if (!files.provenance) return { problems: files.problems };
  return { problems: [...files.problems, ...checkServed(files.provenance, served)], ...(files.digest ? { digest: files.digest } : {}) };
}

/* ------------------------------------------------------------------ */
/* Sprint 12 (SEC-S12): installed dependencies, file by file           */
/* ------------------------------------------------------------------ */

/** The package.json nearest the build (the app's), or undefined. */
function nearestPackageJson(from: string): string | undefined {
  let dir = resolve(from);
  for (;;) {
    const candidate = join(dir, 'package.json');
    if (existsSync(candidate)) return candidate;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}
/** Where Node finds package `name` from directory `from` (node_modules up the tree), or undefined. */
function packageDir(from: string, name: string): string | undefined {
  let dir = resolve(from);
  for (;;) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return candidate;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}
/** A package's own files (its nested node_modules are packages of their own), POSIX paths. */
function packageFiles(dir: string, root: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '.git') continue;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) packageFiles(full, root, out);
    else if (stat.isFile()) out.push(relative(root, full).split(sep).join('/'));
  }
}
type PackageJson = { name?: string; version?: string; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> };

/**
 * The closure of the production `dependencies` (and installed `optionalDependencies`) of the
 * package.json nearest the build, resolved as Node resolves them (links followed), each package's files
 * hashed. Keys do not depend on where node_modules is, so a build signed on one machine verifies on the
 * one that runs it after `npm ci`. A required package that cannot be found is recorded as missing.
 */
export function dependencyHashes(dir: string): Record<string, string> {
  const appPackage = nearestPackageJson(dir);
  if (!appPackage) return {};
  const out: Record<string, string> = {};
  const seen = new Set<string>();
  const app = JSON.parse(readFileSync(appPackage, 'utf8')) as PackageJson;
  const queue: { name: string; from: string; optional: boolean }[] = [
    ...Object.keys(app.dependencies ?? {}).map((name) => ({ name, from: dirname(appPackage), optional: false })),
    ...Object.keys(app.optionalDependencies ?? {}).map((name) => ({ name, from: dirname(appPackage), optional: true })),
  ];
  while (queue.length) {
    const { name, from, optional } = queue.shift() as { name: string; from: string; optional: boolean };
    const found = packageDir(from, name);
    if (!found) {
      if (!optional) out[`${name}@?/`] = 'missing';
      continue;
    }
    const real = realpathSync(found);
    if (seen.has(real)) continue;
    seen.add(real);
    const pkg = JSON.parse(readFileSync(join(real, 'package.json'), 'utf8')) as PackageJson;
    const files: string[] = [];
    packageFiles(real, real, files);
    for (const file of files) out[`${pkg.name ?? name}@${pkg.version ?? '?'}/${file}`] = sha256(readFileSync(join(real, file)));
    for (const dep of Object.keys(pkg.dependencies ?? {})) queue.push({ name: dep, from: real, optional: false });
    for (const dep of Object.keys(pkg.optionalDependencies ?? {})) queue.push({ name: dep, from: real, optional: true });
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** The installed dependencies against the signed provenance: missing, changed or added files. */
export function checkDependencies(dir: string, provenance: Provenance): string[] {
  if (!provenance.dependencies) return ['the provenance lists no dependency hashes (sign the build again with this version of luxel)'];
  const now = dependencyHashes(dir);
  const problems: string[] = [];
  for (const [file, hash] of Object.entries(provenance.dependencies)) {
    if (!(file in now)) problems.push(`dependency file missing: ${file}`);
    else if (now[file] !== hash) problems.push(`dependency file changed: ${file}`);
  }
  for (const file of Object.keys(now)) if (!(file in provenance.dependencies)) problems.push(`dependency file added: ${file}`);
  return problems;
}


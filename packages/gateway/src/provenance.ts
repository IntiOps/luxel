// Sprint 11 (H-PROVENANCE, ADR-048): what was built is what is served.
//
// `luxel sign` writes, next to the build, a provenance manifest and its ed25519 signature:
//
//   <outDir>/.luxel/provenance.json   canonical JSON (sorted keys, no spaces), see `Provenance`
//   <outDir>/.luxel/provenance.sig    {"alg":"ed25519","kid":"…","sig":"<base64url>"}
//
// The signed manifest records each entry in the standalone release tree and every byte the host
// serves, including static pages filled at start. It also carries compiler, protocol and runtime
// versions and a CycloneDX SBOM. The bootstrap checks the signed tree before it loads the gateway.
// The manifest's sha256 digest enters every view and form token's MAC and names the build for revocation.
import { createHash, createPrivateKey, createPublicKey, sign as edSign, type KeyObject } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { inspectTree, keyPart, PROVENANCE_FILE, type ProvenanceKey, sha256, snapshotTree } from './cli.js';

export { parseProvenanceKeys, PROVENANCE_FILE, sha256, SIGNATURE_FILE, snapshotTree, verifySignature } from './cli.js';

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
  format: 'luxel-provenance/2';
  /** App-relative entry paths, including every installed copy, directory and link. */
  tree: Record<string, string>;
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
   * Prepared production dependency hashes retained for the F3 signing comparison.
   * The signed tree is the authority at start-up.
   */
  dependencies?: Record<string, string>;
  /** CycloneDX 1.5 (no timestamp and no serial number: the same build gives the same bytes). */
  sbom: { bomFormat: 'CycloneDX'; specVersion: '1.5'; version: 1; components: SbomComponent[] };
}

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

/** The build digest: sha256 of provenance.json (or of build.json for an unsigned build), hex. */
export function buildDigest(dir: string): string {
  const signed = join(dir, PROVENANCE_FILE);
  const file = existsSync(signed) ? signed : join(dir, '.luxel', 'build.json');
  return existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : 'unbuilt';
}

function walk(dir: string, root: string, out: string[], parents = new Set<string>()): void {
  if (!existsSync(dir)) return;
  const real = realpathSync(dir);
  if (parents.has(real)) return;
  parents.add(real);
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, root, out, parents);
    else out.push(relative(root, full).split(sep).join('/'));
  }
  parents.delete(real);
}

/** Every file in the outputs the compiler owns, as outDir-relative POSIX paths. */
export function ownedFiles(dir: string): string[] {
  const out: string[] = [];
  for (const d of OWNED_DIRS) walk(join(dir, d), dir, out);
  for (const f of OWNED_FILES) if (existsSync(join(dir, f))) out.push(f);
  return out.sort();
}

function readJson<T>(file: string): T {
  const text = readFileSync(file, 'utf8');
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`${file} is not valid JSON`);
  }
}

/** The app's dependencies from its package-lock.json (name, version, integrity), sorted. */
export function sbomFromLock(lockPath: string): Provenance['sbom'] {
  const components: SbomComponent[] = [];
  if (existsSync(lockPath)) {
    const lock = readJson<{ packages?: Record<string, { version?: string; integrity?: string; link?: boolean; dev?: boolean }> }>(lockPath);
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

/** Signature and tree check, without any host start conditions. */
export function checkBuildFiles(dir: string, keys: Parameters<typeof inspectTree>[1]): Omit<ReturnType<typeof inspectTree>, 'refusal'> {
  const { problems, provenance, digest } = inspectTree(dir, keys);
  return { problems, ...(provenance ? { provenance } : {}), ...(digest ? { digest } : {}) };
}

/** Check the signed tree and a caller-provided list of served hashes. */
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
function packageFiles(dir: string, root: string, out: string[], parents = new Set<string>()): void {
  const real = realpathSync(dir);
  if (parents.has(real)) return;
  parents.add(real);
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '.git') continue;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) packageFiles(full, root, out, parents);
    else if (stat.isFile()) out.push(relative(root, full).split(sep).join('/'));
  }
  parents.delete(real);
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
  const app = readJson<PackageJson>(appPackage);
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
    const pkg = readJson<PackageJson>(join(real, 'package.json'));
    const files: string[] = [];
    packageFiles(real, real, files);
    for (const file of files) out[`${pkg.name ?? name}@${pkg.version ?? '?'}/${file}`] = sha256(readFileSync(join(real, file)));
    for (const dep of Object.keys(pkg.dependencies ?? {})) queue.push({ name: dep, from: real, optional: false });
    for (const dep of Object.keys(pkg.optionalDependencies ?? {})) queue.push({ name: dep, from: real, optional: true });
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Compare the installed subtree by location, including unlisted and duplicate packages. */
export function checkDependencies(dir: string, provenance: Provenance): string[] {
  const now = snapshotTree(dir);
  const problems: string[] = [];
  const installed = (path: string) => path.split('/').includes('node_modules');
  for (const [file, value] of Object.entries(provenance.tree)) {
    if (!installed(file)) continue;
    if (!Object.hasOwn(now, file)) problems.push(`dependency file missing: ${file}`);
    else if (now[file] !== value) problems.push(`dependency file changed: ${file}`);
  }
  for (const file of Object.keys(now)) if (installed(file) && !Object.hasOwn(provenance.tree, file)) problems.push(`dependency file added: ${file}`);
  return problems;
}

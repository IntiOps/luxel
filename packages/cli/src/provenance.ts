// Sprint 11 (H-PROVENANCE, ADR-048): luxel keygen | luxel sign | luxel verify | luxel revoke.
//
//   luxel keygen [--kid <id>]          a new ed25519 key pair: LUXEL_SIGNING_KEY (keep it in a
//                                      secret store, never in the repository) and the matching
//                                      LUXEL_PROVENANCE_KEYS entry for every host
//   luxel sign --prepare [--out <dir>] writes unsigned .luxel/provenance.json (runs app code)
//   luxel sign [--out <dir>]           signs the prepared metadata and assembled tree, then prints
//                                      the build digest without running app code
//   luxel verify [--out <dir>]         verify the signature and tree (without running app code)
//                                      (LUXEL_PROVENANCE_KEYS)
//   luxel revoke <digest> [--actor <label>] [--json] [--out <dir>]
//                                      adds a build digest to the bindings' revocation list
//                                      (shared: every node stops serving that build); a list with an
//                                      audit records the label and the database role (ADR-075 A1.5)
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
// These imports (and their parser and esbuild dependencies) resolve from the CLI installation.
import { serverModuleFiles } from '@luxel-framework/compiler';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  buildApp,
  canonicalJson,
  dependencyHashes,
  fillStaticPages,
  loadViews,
  ownedFiles,
  PROVENANCE_FILE,
  parseProvenanceKeys,
  parseSigningKey,
  readHostConfig,
  SIGNATURE_FILE,
  sbomFromLock,
  servedHashes,
  sha256,
  signProvenance,
} from '@luxel-framework/gateway';

export class ProvenanceError extends Error {}

export function keygen(kid = 'k1'): { signingKey: string; provenanceKey: string } {
  if (!/^[A-Za-z0-9_-]{1,16}$/.test(kid)) throw new ProvenanceError('a key id is 1–16 characters of A–Z, a–z, 0–9, _ and -');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const d = (privateKey.export({ format: 'jwk' }) as { d: string }).d;
  const x = (publicKey.export({ format: 'jwk' }) as { x: string }).x;
  return { signingKey: `${kid}:${d}`, provenanceKey: `${kid}:${x}` };
}

/** The nearest package-lock.json above the build (the app's dependencies). */
function findLock(from: string): string | undefined {
  let dir = resolve(from);
  for (;;) {
    const lock = join(dir, 'package-lock.json');
    if (existsSync(lock)) return lock;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

/** What the host will serve, computed exactly as luxel-host computes it at start-up. */
async function servedOf(dir: string): Promise<Record<string, string>> {
  const { config } = readHostConfig(join(dir, 'luxel.config.json'));
  const app = buildApp(config, dir);
  const { views } = await loadViews(config, dir, app);
  return servedHashes(app, await fillStaticPages(config, app, views));
}

// Resolve the verifier from the CLI installation, never from the app. The type comes
// from the referenced gateway project even when the workspace has an older CLI installed.
type ProvenanceModule = typeof import('../../gateway/src/provenance.js');
type Provenance = import('../../gateway/src/provenance.js').Provenance;
const verifierPackage = '@luxel-framework/gateway/provenance';
type Prepared = Omit<Provenance, 'format' | 'tree'> & { format: 'luxel-provenance/1' };

function inTree(dir: string, file: string): boolean {
  const path = relative(dir, resolve(dir, file));
  return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
}

function signingRuntime(packageName: string): string {
  if (!/^(?:@[a-z0-9_-][a-z0-9._-]*\/)?[a-z0-9_-][a-z0-9._-]*$/i.test(packageName)) {
    throw new ProvenanceError('signing requires a named runtime package installed with the signing CLI');
  }
  return fileURLToPath(import.meta.resolve(`${packageName}/package.json`));
}

/** Everything in the provenance that can be checked without importing the app. */
async function buildProvenance(dir: string, resolveRuntime: (packageName: string) => string): Promise<Omit<Prepared, 'served'>> {
  const reportPath = join(dir, '.luxel', 'build.json');
  if (!existsSync(reportPath)) throw new ProvenanceError(`no build in ${dir} (run luxel build first)`);
  const reportText = readFileSync(reportPath, 'utf8');
  let report: { compiler: string; vsa: string; files: Record<string, string> };
  try {
    report = JSON.parse(reportText) as typeof report;
  } catch {
    throw new ProvenanceError('.luxel/build.json is not valid JSON (run luxel build again)');
  }
  // The build on disk must be exactly what the compiler wrote: nothing changed, nothing added.
  for (const [file, hash] of Object.entries(report.files)) {
    if (!inTree(dir, file) || !existsSync(join(dir, file)) || sha256(readFileSync(join(dir, file))) !== hash) throw new ProvenanceError(`build file changed or missing since luxel build: ${file}`);
  }
  const listed = new Set([...Object.keys(report.files), '.luxel/build.json', PROVENANCE_FILE, SIGNATURE_FILE]);
  const extra = ownedFiles(dir).filter((f) => !listed.has(f));
  if (extra.length) throw new ProvenanceError(`files the build did not write: ${extra.slice(0, 5).join(', ')}${extra.length > 5 ? ' …' : ''}`);
  const { config } = readHostConfig(join(dir, 'luxel.config.json'));
  const runtimePkg = resolveRuntime(config.runtime);
  const runtimeVersion = (JSON.parse(readFileSync(runtimePkg, 'utf8')) as { version: string }).version;
  const shipped = JSON.parse(readFileSync(join(dirname(runtimePkg), 'dist', 'runtime-manifest.json'), 'utf8')) as { modules: Record<string, { integrity: string }> };
  const lock = findLock(dir);
  // The SBOM comes from the lockfile: a build without one cannot say what it depends on.
  if (!lock) throw new ProvenanceError('no package-lock.json above the build: the provenance lists the dependencies from it (run npm install)');
  return {
    format: 'luxel-provenance/1',
    compiler: report.compiler,
    vsa: report.vsa,
    runtime: { version: runtimeVersion, modules: Object.fromEntries(Object.entries(shipped.modules).map(([n, m]) => [n, m.integrity])) },
    files: report.files,
    // Sprint 11 (red team RT-8): the bindings and every local module the host runs through them or
    // through the handlers (a backdoor there would otherwise start under a valid signature).
    server: Object.fromEntries((await serverModuleFiles(dir, [config.bindings, ...(config.events ? [config.events] : [])])).filter((f) => !f.startsWith('.luxel/')).map((f) => [f, sha256(readFileSync(join(dir, f)))])),
    sbom: sbomFromLock(lock),
    // Sprint 12 (SEC-S12): every installed production dependency, file by file (luxel-host included).
    dependencies: dependencyHashes(dir),
  };
}

export async function prepareBuild(dir: string): Promise<{ files: number; served: number }> {
  checkSignaturePath(dir);
  const appRequire = createRequire(join(dir, 'package.json'));
  const build = await buildProvenance(dir, (runtime) => appRequire.resolve(`${runtime}/package.json`));
  const served = await servedOf(dir);
  const bytes = Buffer.from(`${canonicalJson({ ...build, served })}\n`);
  rmSync(join(dir, SIGNATURE_FILE), { force: true });
  replaceFile(join(dir, PROVENANCE_FILE), bytes);
  return { files: Object.keys(build.files).length, served: Object.keys(served).length };
}

function preparedServed(bytes: Buffer): Provenance['served'] {
  let prepared: { served?: unknown } | null;
  try {
    prepared = JSON.parse(bytes.toString('utf8')) as { served?: unknown } | null;
  } catch {
    throw new ProvenanceError('prepared provenance is not valid JSON (run `luxel sign --prepare` again)');
  }
  const served = prepared?.served;
  if (!served || typeof served !== 'object' || Array.isArray(served) || !Object.entries(served).every(([url, hash]) =>
    ((url.startsWith('/') && !url.startsWith('//') && url.length > 1) || /^static:[a-z][a-z0-9-]{0,62}\/[a-z][a-z0-9-]{0,62}$/.test(url)) &&
    typeof hash === 'string' && /^sha256-[A-Za-z0-9+/]{43}=$/.test(hash))) {
    throw new ProvenanceError('prepared provenance: bad served list (run `luxel sign --prepare` again)');
  }
  return served as Provenance['served'];
}

function checkSignaturePath(dir: string): void {
  for (const file of [dirname(SIGNATURE_FILE), SIGNATURE_FILE, PROVENANCE_FILE]) {
    const entry = lstatSync(join(dir, file), { throwIfNoEntry: false });
    if (entry?.isSymbolicLink()) throw new ProvenanceError(`refused: ${file} is a symbolic link`);
    if (entry && !(file === dirname(SIGNATURE_FILE) ? entry.isDirectory() : entry.isFile())) {
      throw new ProvenanceError(`refused: unsupported signature entry ${file}`);
    }
  }
}

function replaceFile(target: string, bytes: Buffer): void {
  const temporary = join(dirname(target), `.provenance-${randomUUID()}.tmp`);
  const fd = openSync(temporary, 'wx');
  try {
    try {
      writeFileSync(fd, bytes);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, target);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

export async function signBuild(dir: string, signingSpec: string | undefined): Promise<{ digest: string; files: number; served: number }> {
  const signing = parseSigningKey(signingSpec);
  dir = realpathSync.native(dir);
  checkSignaturePath(dir);
  const path = join(dir, PROVENANCE_FILE);
  if (!existsSync(path)) throw new ProvenanceError('no prepared provenance (run `luxel sign --prepare` first, without the key)');
  const { snapshotTree }: ProvenanceModule = await import(verifierPackage);
  // Validate the whole deploy before reading the prepared data or inspecting any build paths.
  const tree = snapshotTree(dir);
  const bytes = readFileSync(path);
  const served = preparedServed(bytes);
  const build = await buildProvenance(dir, signingRuntime);
  const final: Provenance = { ...build, format: 'luxel-provenance/2', served, tree };
  const finalized = Buffer.from(`${canonicalJson(final)}\n`);
  const prepared = Buffer.from(`${canonicalJson({ ...build, served })}\n`);
  if (!prepared.equals(bytes) && !finalized.equals(bytes)) {
    throw new ProvenanceError('the provenance, build, server files or dependencies changed since prepare (run `luxel sign --prepare` again)');
  }
  if (Object.keys(build.server).some((file) => !inTree(dir, file))) {
    throw new ProvenanceError('the prepared server files must be inside the standalone app tree');
  }
  if (canonicalJson(snapshotTree(dir)) !== canonicalJson(tree)) {
    throw new ProvenanceError('the app tree changed during signing');
  }

  const signature = signProvenance(finalized, signing);
  checkSignaturePath(dir);
  // A partial write must leave an unsigned deployment. Replacing rather than truncating
  // also avoids modifying any hardlink to a previous manifest or signature.
  rmSync(join(dir, SIGNATURE_FILE), { force: true });
  replaceFile(path, finalized);
  replaceFile(join(dir, SIGNATURE_FILE), signature);
  return { digest: createHash('sha256').update(finalized).digest('hex'), files: Object.keys(build.files).length, served: Object.keys(served).length };
}

export async function verifyBuild(dir: string, keysSpec: string | undefined): Promise<{ problems: string[]; digest?: string }> {
  const { checkBuildFiles }: ProvenanceModule = await import(verifierPackage);
  const { problems, digest } = checkBuildFiles(dir, parseProvenanceKeys(keysSpec));
  return { problems, ...(digest ? { digest } : {}) };
}

export async function revokeBuild(dir: string, digest: string, actor?: string): Promise<string> {
  if (!/^[0-9a-f]{64}$/.test(digest)) throw new ProvenanceError('a build digest is 64 hex characters (luxel sign prints it)');
  const { config } = readHostConfig(join(dir, 'luxel.config.json'));
  const bindings = (await import(pathToFileURL(resolve(dir, config.bindings)).href)) as { revocations?: { kind: string; shared: boolean; revoke(d: string, by?: { actor?: string }): Promise<void> } };
  if (!bindings.revocations) throw new ProvenanceError('the bindings export no revocation list: with one node, set LUXEL_REVOKED_BUILDS on the host and restart it');
  // 0.6.0 (ADR-075 A1.5): the operator's label, for a list that keeps an audit (the database role is the list's own).
  await bindings.revocations.revoke(digest, actor === undefined ? {} : { actor });
  return bindings.revocations.kind;
}

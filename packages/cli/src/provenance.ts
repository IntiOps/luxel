// Sprint 11 (H-PROVENANCE, ADR-048): luxel keygen | luxel sign | luxel verify | luxel revoke.
//
//   luxel keygen [--kid <id>]          a new ed25519 key pair: LUXEL_SIGNING_KEY (keep it in a
//                                      secret store, never in the repository) and the matching
//                                      LUXEL_PROVENANCE_KEYS entry for every host
//   luxel sign [--out <dir>]           writes .luxel/provenance.json and .luxel/provenance.sig next
//                                      to the build (LUXEL_SIGNING_KEY); prints the build digest
//   luxel verify [--out <dir>]         what a production host checks at start-up, without serving
//                                      (LUXEL_PROVENANCE_KEYS)
//   luxel revoke <digest> [--out <dir>] adds a build digest to the bindings' revocation list
//                                      (shared: every node stops serving that build)
import { createHash, generateKeyPairSync } from 'node:crypto';
import { serverModuleFiles } from '@luxel-framework/compiler';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  buildApp,
  canonicalJson,
  checkBuildFiles,
  checkDependencies,
  checkServed,
  dependencyHashes,
  fillStaticPages,
  loadViews,
  ownedFiles,
  PROVENANCE_FILE,
  type Provenance,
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

export async function signBuild(dir: string, signingSpec: string | undefined): Promise<{ digest: string; files: number; served: number }> {
  const signing = parseSigningKey(signingSpec);
  const reportPath = join(dir, '.luxel', 'build.json');
  if (!existsSync(reportPath)) throw new ProvenanceError(`no build in ${dir} (run luxel build first)`);
  const report = JSON.parse(readFileSync(reportPath, 'utf8')) as { compiler: string; vsa: string; files: Record<string, string> };
  // The build on disk must be exactly what the compiler wrote: nothing changed, nothing added.
  for (const [file, hash] of Object.entries(report.files)) {
    if (!existsSync(join(dir, file)) || sha256(readFileSync(join(dir, file))) !== hash) throw new ProvenanceError(`build file changed or missing since luxel build: ${file}`);
  }
  const listed = new Set([...Object.keys(report.files), '.luxel/build.json', PROVENANCE_FILE, SIGNATURE_FILE]);
  const extra = ownedFiles(dir).filter((f) => !listed.has(f));
  if (extra.length) throw new ProvenanceError(`files the build did not write: ${extra.slice(0, 5).join(', ')}${extra.length > 5 ? ' …' : ''}`);
  const { config } = readHostConfig(join(dir, 'luxel.config.json'));
  const runtimePkg = createRequire(join(dir, 'package.json')).resolve(`${config.runtime}/package.json`);
  const runtimeVersion = (JSON.parse(readFileSync(runtimePkg, 'utf8')) as { version: string }).version;
  const shipped = JSON.parse(readFileSync(join(dirname(runtimePkg), 'dist', 'runtime-manifest.json'), 'utf8')) as { modules: Record<string, { integrity: string }> };
  const lock = findLock(dir);
  // The SBOM comes from the lockfile: a build without one cannot say what it depends on.
  if (!lock) throw new ProvenanceError('no package-lock.json above the build: the provenance lists the dependencies from it (run npm install)');
  const provenance: Provenance = {
    format: 'luxel-provenance/1',
    compiler: report.compiler,
    vsa: report.vsa,
    runtime: { version: runtimeVersion, modules: Object.fromEntries(Object.entries(shipped.modules).map(([n, m]) => [n, m.integrity])) },
    files: report.files,
    served: await servedOf(dir),
    // Sprint 11 (red team RT-8): the bindings and every local module the host runs through them or
    // through the handlers (a backdoor there would otherwise start under a valid signature).
    server: Object.fromEntries((await serverModuleFiles(dir, [config.bindings, ...(config.events ? [config.events] : [])])).filter((f) => !f.startsWith('.luxel/')).map((f) => [f, sha256(readFileSync(join(dir, f)))])),
    sbom: sbomFromLock(lock),
    // Sprint 12 (SEC-S12): every installed production dependency, file by file (luxel-host included).
    dependencies: dependencyHashes(dir),
  };
  const bytes = Buffer.from(`${canonicalJson(provenance)}\n`);
  writeFileSync(join(dir, PROVENANCE_FILE), bytes);
  writeFileSync(join(dir, SIGNATURE_FILE), signProvenance(bytes, signing));
  return { digest: createHash('sha256').update(bytes).digest('hex'), files: Object.keys(report.files).length, served: Object.keys(provenance.served).length };
}

export async function verifyBuild(dir: string, keysSpec: string | undefined): Promise<{ problems: string[]; digest?: string }> {
  // Match the host: check the signature, build files and dependencies before running any app code.
  const { problems, provenance, digest } = checkBuildFiles(dir, parseProvenanceKeys(keysSpec));
  const checked = { problems, ...(digest ? { digest } : {}) };
  if (!provenance || problems.length) return checked;
  const dependencies = checkDependencies(dir, provenance);
  if (dependencies.length) return { ...checked, problems: dependencies };
  return { ...checked, problems: checkServed(provenance, await servedOf(dir)) };
}

export async function revokeBuild(dir: string, digest: string): Promise<string> {
  if (!/^[0-9a-f]{64}$/.test(digest)) throw new ProvenanceError('a build digest is 64 hex characters (luxel sign prints it)');
  const { config } = readHostConfig(join(dir, 'luxel.config.json'));
  const bindings = (await import(pathToFileURL(resolve(dir, config.bindings)).href)) as { revocations?: { kind: string; shared: boolean; revoke(d: string): Promise<void> } };
  if (!bindings.revocations) throw new ProvenanceError('the bindings export no revocation list: with one node, set LUXEL_REVOKED_BUILDS on the host and restart it');
  await bindings.revocations.revoke(digest);
  return bindings.revocations.kind;
}

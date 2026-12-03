#!/usr/bin/env node
// luxel build [--json] [--root <dir>]     compile the project (luxel.config.ts) into its outputs
// luxel dev [--port <n>] [--host <address>] [--root <dir>]   build, serve (loopback unless --host), rebuild on save and reload
// luxel check [--json] [--root <dir>] [--out <dir>] [--surface <file.json>]
//                                         verify the policies on the build (ADR-020); with
//                                         --surface, check a dynamic surface (untrusted JSON)
// luxel test [files…] [--mutate-bindings [--jobs <n>] [--mutant-timeout <ms>]] [--json] [--root <dir>]
//                                         run the app's screen tests against its build, without a
//                                         browser (Sprint 12.3, ADR-061 §5; packages/cli/src/test)
//
// Sprint 11 (ADR-048), provenance: luxel keygen [--kid <id>] | luxel sign [--out <dir>] |
//   luxel verify [--out <dir>] | luxel revoke <digest> [--out <dir>]   (packages/cli/src/provenance.ts)
//
// Exit codes: 0 ok, 1 diagnostics with errors, 2 usage.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkProject, checkSurface, type SurfaceContractView } from '@luxel-framework/check';
import { type StaticManifest, validateStaticManifest } from '@luxel-framework/protocol';
import { buildProject, type Diagnostic, formatText, writeBuild } from '@luxel-framework/compiler';
import { DevRefused, startDev } from './dev.js';
import { keygen, ProvenanceError, revokeBuild, signBuild, verifyBuild } from './provenance.js';
import { runTestCommand } from './test/run.js';

const USAGE =
  'usage: luxel build [--json] [--root <dir>] | luxel dev [--port <n>] [--host <address>] [--root <dir>] | luxel check [--json] [--root <dir>] [--out <dir>] [--surface <file.json>] | luxel test [files…] [--mutate-bindings [--jobs <n>] [--mutant-timeout <ms>]] [--json] [--root <dir>] | luxel keygen [--kid <id>] | luxel sign|verify [--root <dir>] [--out <dir>] | luxel revoke <digest> [--root <dir>] [--out <dir>]';

function parse(argv: string[]): { command: string | undefined; json: boolean; root: string; port: number; out?: string; surface?: string; kid?: string; digest?: string; host?: string; mutate: boolean; files: string[]; jobs?: number; mutantTimeoutMs?: number } | null {
  const [command, ...rest] = argv;
  let json = false;
  let root = process.cwd();
  let port = Number(process.env['PORT'] ?? 4321);
  let out: string | undefined;
  let surface: string | undefined;
  let kid: string | undefined;
  let host: string | undefined;
  let digest: string | undefined;
  let mutate = false;
  let jobs: number | undefined;
  let mutantTimeoutMs: number | undefined;
  const files: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--json') json = true;
    else if (arg === '--root' && rest[i + 1]) root = resolve(rest[++i] as string);
    else if (arg === '--port' && /^\d+$/.test(rest[i + 1] ?? '')) port = Number(rest[++i]);
    else if (arg === '--host' && command === 'dev' && rest[i + 1]) host = rest[++i];
    else if (arg === '--out' && rest[i + 1]) out = rest[++i];
    else if (arg === '--surface' && rest[i + 1]) surface = rest[++i];
    else if (arg === '--kid' && rest[i + 1]) kid = rest[++i];
    else if (command === 'test' && arg === '--mutate-bindings') mutate = true;
    else if (command === 'test' && arg === '--jobs' && /^[1-9]\d?$/.test(rest[i + 1] ?? '')) jobs = Number(rest[++i]);
    else if (command === 'test' && arg === '--mutant-timeout' && /^[1-9]\d{0,8}$/.test(rest[i + 1] ?? '')) mutantTimeoutMs = Number(rest[++i]);
    else if (command === 'test' && arg && !arg.startsWith('-')) files.push(resolve(arg));
    else if (command === 'revoke' && digest === undefined && /^[0-9a-f]{64}$/.test(arg ?? '')) digest = arg;
    else return null;
  }
  return { command, json, root, port, mutate, files, ...(jobs ? { jobs } : {}), ...(mutantTimeoutMs ? { mutantTimeoutMs } : {}), ...(out ? { out } : {}), ...(surface ? { surface } : {}), ...(kid ? { kid } : {}), ...(digest ? { digest } : {}), ...(host ? { host } : {}) };
}

const options = parse(process.argv.slice(2));
if (!options || !['build', 'dev', 'check', 'test', 'keygen', 'sign', 'verify', 'revoke'].includes(options.command ?? '') || (options.command === 'revoke' && !options.digest)) {
  console.error(USAGE);
  process.exit(2);
}

if (options.command === 'build') {
  const result = await buildProject({ root: options.root });
  const errors = result.diagnostics.filter((d: Diagnostic) => d.severity === 'error').length;
  if (result.ok) writeBuild(result);
  if (options.json) {
    const outputs = result.ok ? JSON.parse(result.files.get('.luxel/build.json')?.toString('utf8') ?? '{}').files : {};
    process.stdout.write(`${JSON.stringify({ ok: result.ok, errors, warnings: result.diagnostics.length - errors, diagnostics: result.diagnostics, outputs }, null, 2)}\n`);
  } else {
    if (result.diagnostics.length) process.stderr.write(`${formatText(result.diagnostics, options.root)}\n`);
    if (result.ok) {
      const views = [...result.files.keys()].filter((f) => f.startsWith('manifests/')).length;
      process.stdout.write(`luxel build: ${views} views, ${result.files.size} files → ${result.outDir}\n`);
    } else {
      process.stderr.write(`luxel build: failed with ${errors} error(s)\n`);
    }
  }
  process.exit(result.ok ? 0 : 1);
} else if (options.command === 'check') {
  // The build's output directory: --out, or where luxel.config.json is (the project, or dist/).
  const out = options.out ? resolve(options.root, options.out) : [options.root, join(options.root, 'dist')].find((d) => existsSync(join(d, 'luxel.config.json')));
  if (!out || !existsSync(join(out, 'luxel.config.json'))) {
    console.error('luxel check: no build found (run luxel build first, or pass --out <dir>)');
    process.exit(2);
  }
  const project = checkProject({ dir: out });
  let surfaceDiagnostics: Diagnostic[] = [];
  if (options.surface) {
    const config = JSON.parse(readFileSync(join(out, 'luxel.config.json'), 'utf8')) as { views: Record<string, { manifest?: string }>; policies?: Record<string, unknown> };
    const contract = (JSON.parse(readFileSync(join(out, '.luxel', 'events.json'), 'utf8')) as { views: Record<string, { paths?: SurfaceContractView['paths']; events: SurfaceContractView['events'] }> }).views;
    const manifest = (id: string): StaticManifest | undefined => {
      const file = config.views[id]?.manifest;
      if (!file) return undefined;
      const resolved = JSON.parse(readFileSync(join(out, file), 'utf8').replace(/"asset:([^"]+?)(\.[a-z]+)"/g, '"/_luxel/a/$1.000000000000$2"'));
      const checked = validateStaticManifest(resolved);
      return checked.ok ? checked.value : undefined;
    };
    const surface = checkSurface(JSON.parse(readFileSync(resolve(options.root, options.surface), 'utf8')), {
      contract: Object.fromEntries(Object.entries(contract).map(([id, v]) => [id, { paths: v.paths ?? {}, events: v.events }])),
      manifest,
      ...(config.policies ? { policies: config.policies } : {}),
    });
    surfaceDiagnostics = surface.diagnostics;
  }
  const diagnostics = [...project.diagnostics, ...surfaceDiagnostics];
  const ok = !diagnostics.some((d) => d.severity === 'error');
  if (options.json) {
    process.stdout.write(`${JSON.stringify({ ok, diagnostics, policies: project.policies, pages: project.pages }, null, 2)}\n`);
  } else {
    if (diagnostics.length) process.stderr.write(`${formatText(diagnostics, out)}\n`);
    for (const p of project.policies) process.stdout.write(`  ${p.policy.padEnd(20)} ${p.verifiability.padEnd(12)} ${p.verdict.padEnd(26)} ${p.detail}\n`);
    process.stdout.write(`luxel check: ${ok ? 'ok' : 'failed'} — ${diagnostics.filter((d) => d.severity === 'error').length} error(s), ${diagnostics.filter((d) => d.severity === 'warning').length} warning(s)\n`);
  }
  process.exit(ok ? 0 : 1);
} else if (options.command === 'test') {
  process.exit(await runTestCommand({ root: options.root, files: options.files, mutate: options.mutate, json: options.json, ...(options.jobs ? { jobs: options.jobs } : {}), ...(options.mutantTimeoutMs ? { mutantTimeoutMs: options.mutantTimeoutMs } : {}) }));
} else if (['keygen', 'sign', 'verify', 'revoke'].includes(options.command as string)) {
  const out = options.out ? resolve(options.root, options.out) : ([options.root, join(options.root, 'dist')].find((d) => existsSync(join(d, 'luxel.config.json'))) ?? options.root);
  try {
    if (options.command === 'keygen') {
      const pair = keygen(options.kid);
      process.stdout.write(`# Keep the signing key in a secret store; never commit it.\nLUXEL_SIGNING_KEY=${pair.signingKey}\n# Every host verifies with the public key:\nLUXEL_PROVENANCE_KEYS=${pair.provenanceKey}\n`);
    } else if (options.command === 'sign') {
      const signed = await signBuild(out, process.env['LUXEL_SIGNING_KEY']);
      process.stdout.write(`luxel sign: ${signed.files} build files, ${signed.served} served files; build digest ${signed.digest}\n`);
    } else if (options.command === 'verify') {
      const checked = await verifyBuild(out, process.env['LUXEL_PROVENANCE_KEYS']);
      if (checked.problems.length) {
        process.stderr.write(`${checked.problems.map((p) => `  ${p}`).join('\n')}\nluxel verify: failed — ${checked.problems.length} problem(s)\n`);
        process.exit(1);
      }
      process.stdout.write(`luxel verify: ok — build digest ${checked.digest}\n`);
    } else {
      const kind = await revokeBuild(out, options.digest as string);
      process.stdout.write(`luxel revoke: ${(options.digest as string).slice(0, 12)}… revoked in the ${kind} list\n`);
    }
    process.exit(0);
  } catch (error) {
    console.error(`luxel ${options.command}: ${error instanceof ProvenanceError || error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
} else {
  try {
    await startDev({ root: options.root, port: options.port, ...(options.host ? { host: options.host } : {}) });
  } catch (error) {
    // Sprint 10 (SEC-S10): never in production; any other failure to start is reported too.
    console.error(`luxel dev: ${error instanceof DevRefused ? 'refused' : 'could not start'}: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

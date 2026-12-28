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
// Sprint 11 (ADR-048), provenance: luxel keygen [--kid <id>] | luxel sign [--prepare] [--out <dir>] |
//   luxel verify [--out <dir>] | luxel revoke <digest> [--actor <label>] [--json] [--out <dir>]   (packages/cli/src/provenance.ts)
// 0.6.0 (ADR-075), graded containment: luxel contain read-only | event <view> <event> | view <view> --actor <label> |
//   luxel contain --list | luxel contain --init | luxel release <entry-id> | --all --actor <label>   (packages/cli/src/containment.ts)
//
// Exit codes: 0 ok, 1 diagnostics with errors, 2 usage.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SurfaceContractView } from '@luxel-framework/check';
import type { StaticManifest } from '@luxel-framework/protocol';
import type { Diagnostic } from '@luxel-framework/compiler';

const USAGE =
  'usage: luxel build [--json] [--root <dir>] | luxel dev [--port <n>] [--host <address>] [--root <dir>] | luxel check [--json] [--root <dir>] [--out <dir>] [--surface <file.json>] | luxel test [files…] [--mutate-bindings [--jobs <n>] [--mutant-timeout <ms>]] [--json] [--root <dir>] | luxel keygen [--kid <id>] | luxel sign [--prepare] [--root <dir>] [--out <dir>] | luxel verify [--root <dir>] [--out <dir>] | luxel revoke <digest> [--actor <label>] [--json] [--root <dir>] [--out <dir>] | luxel contain read-only | event <view> <event> | view <view> --actor <label> [--for <30m>] [--json] | luxel contain --list | luxel contain --init | luxel release <entry-id> | --all --actor <label>';

function parse(argv: string[]): { command: string | undefined; json: boolean; root: string; port: number; out?: string; surface?: string; kid?: string; digest?: string; actor?: string; host?: string; prepare: boolean; mutate: boolean; files: string[]; jobs?: number; mutantTimeoutMs?: number } | null {
  const [command, ...rest] = argv;
  let json = false;
  let root = process.cwd();
  let port = Number(process.env['PORT'] ?? 4321);
  let out: string | undefined;
  let surface: string | undefined;
  let kid: string | undefined;
  let host: string | undefined;
  let digest: string | undefined;
  let actor: string | undefined;
  let prepare = false;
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
    else if (command === 'sign' && arg === '--prepare') prepare = true;
    else if (command === 'test' && arg === '--mutate-bindings') mutate = true;
    else if (command === 'test' && arg === '--jobs' && /^[1-9]\d?$/.test(rest[i + 1] ?? '')) jobs = Number(rest[++i]);
    else if (command === 'test' && arg === '--mutant-timeout' && /^[1-9]\d{0,8}$/.test(rest[i + 1] ?? '')) mutantTimeoutMs = Number(rest[++i]);
    else if (command === 'test' && arg && !arg.startsWith('-')) files.push(resolve(arg));
    else if (command === 'revoke' && digest === undefined && /^[0-9a-f]{64}$/.test(arg ?? '')) digest = arg;
    // 0.6.0 (ADR-075 A1.5, A2.4): who revokes. Recommended now; it will be required.
    else if (command === 'revoke' && arg === '--actor' && /^[\x20-\x7e]{1,64}$/.test(rest[i + 1] ?? '') && !(rest[i + 1] as string).startsWith('--')) actor = rest[++i];
    else return null;
  }
  return { command, json, root, port, prepare, mutate, files, ...(jobs ? { jobs } : {}), ...(mutantTimeoutMs ? { mutantTimeoutMs } : {}), ...(out ? { out } : {}), ...(surface ? { surface } : {}), ...(kid ? { kid } : {}), ...(digest ? { digest } : {}), ...(actor ? { actor } : {}), ...(host ? { host } : {}) };
}

function within(dir: string, file: string): boolean {
  const path = relative(dir, file);
  return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
}

function pathForms(path: string): string[] {
  return existsSync(path) ? [path, realpathSync(path)] : [path];
}

function nearestMetadataDirectory(from: string, file: string): string | undefined {
  for (let dir = from; ; dir = dirname(dir)) {
    if (existsSync(join(dir, file))) return dir;
    if (dirname(dir) === dir) return undefined;
  }
}

function checkSigningEnvironment(root: string, out: string): void {
  // Node handles quoted arguments and accepts underscores in long option names.
  const nodeOptions = process.env['NODE_OPTIONS']?.match(/(?:[^"\s]+|"(?:[^"\\]|\\.)*")+/g) ?? [];
  const envArgs = nodeOptions.map((option) => option.replace(/"((?:[^"\\]|\\.)*)"/g, (_, quoted: string) => quoted.replace(/\\(.)/g, '$1')));
  for (const [source, args] of [['NODE_OPTIONS', envArgs], ['process.execArgv', process.execArgv]] as const) {
    for (const option of args) {
      const flag = option.split('=', 1)[0]?.replaceAll('_', '-') ?? '';
      if (/^(?:-r|--require|--import|--loader|--experimental-loader)$/.test(flag)) {
        throw new Error(`refused: ${source} contains a Node preload or loader option. This check is a tripwire. Preloads run before the CLI can refuse. Treat the signing key as exposed and rotate it. Start Node in a clean signing environment`);
      }
      if (/^--(?:preserve-symlinks(?:-main)?|experimental-(?:default-)?config-file|config-file|debug-port)$/.test(flag) || flag.startsWith('--inspect')) {
        throw new Error(`refused: ${source} contains ${flag}. Start Node in a clean signing environment`);
      }
    }
  }
  for (const variable of ['ESBUILD_BINARY_PATH', 'NODE_PATH']) {
    if (process.env[variable] !== undefined) throw new Error(`refused: ${variable} is set. Unset it in the signing environment`);
  }
  const cliPaths = [fileURLToPath(import.meta.url), process.argv[1]].flatMap((path) => path ? pathForms(path) : []);
  // Match the provenance lookups from the output directory before loading any framework modules.
  const dirs = [root, out, nearestMetadataDirectory(out, 'package.json'), nearestMetadataDirectory(out, 'package-lock.json')];
  for (const dir of new Set(dirs)) {
    if (dir && pathForms(dir).some((form) => cliPaths.some((cli) => within(form, cli)))) {
      throw new Error('refused: the CLI must be installed outside the build tree. Run node with the CLI from a trusted signing installation');
    }
  }
}

// 0.6.0 (ADR-075): graded containment has its own options (packages/cli/src/containment.ts).
const first = process.argv[2];
if (first === 'contain' || first === 'release') {
  if (process.env['LUXEL_SIGNING_KEY'] !== undefined) {
    console.error(`luxel ${first}: refused: LUXEL_SIGNING_KEY is set (give the key only to \`luxel sign\`)`);
    process.exit(1);
  }
  const { runContainment } = await import('./containment.js');
  process.exit(await runContainment(first, process.argv.slice(3)));
}
const options = parse(process.argv.slice(2));
if (!options || !['build', 'dev', 'check', 'test', 'keygen', 'sign', 'verify', 'revoke'].includes(options.command ?? '') || (options.command === 'revoke' && !options.digest)) {
  console.error(USAGE);
  process.exit(2);
}

const command = options.prepare ? 'sign --prepare' : options.command;
const signing = command === 'sign';
if (process.env['LUXEL_SIGNING_KEY'] !== undefined && !signing && command !== 'keygen') {
  console.error(`luxel ${command}: refused: LUXEL_SIGNING_KEY is set (give the key only to \`luxel sign\`)`);
  process.exit(1);
}
const signingKey = signing ? process.env['LUXEL_SIGNING_KEY'] : undefined;
// Scrub the key before loading the framework so the signer's children do not inherit it.
if (signing) delete process.env['LUXEL_SIGNING_KEY'];

if (options.command === 'build') {
  const { buildProject, formatText, writeBuild } = await import('@luxel-framework/compiler');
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
  const { checkProject, checkSurface } = await import('@luxel-framework/check');
  const { formatText } = await import('@luxel-framework/compiler');
  const { validateStaticManifest } = await import('@luxel-framework/protocol');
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
  const { runTestCommand } = await import('./test/run.js');
  process.exit(await runTestCommand({ root: options.root, files: options.files, mutate: options.mutate, json: options.json, ...(options.jobs ? { jobs: options.jobs } : {}), ...(options.mutantTimeoutMs ? { mutantTimeoutMs: options.mutantTimeoutMs } : {}) }));
} else if (['keygen', 'sign', 'verify', 'revoke'].includes(options.command as string)) {
  const out = options.out ? resolve(options.root, options.out) : ([options.root, join(options.root, 'dist')].find((d) => existsSync(join(d, 'luxel.config.json'))) ?? options.root);
  try {
    if (signing) checkSigningEnvironment(options.root, out);
    const { keygen, prepareBuild, revokeBuild, signBuild, verifyBuild } = await import('./provenance.js');
    if (options.command === 'keygen') {
      const pair = keygen(options.kid);
      process.stdout.write(`# Keep the signing key in a secret store; never commit it.\nLUXEL_SIGNING_KEY=${pair.signingKey}\n# Every host verifies with the public key:\nLUXEL_PROVENANCE_KEYS=${pair.provenanceKey}\n`);
    } else if (options.prepare) {
      const prepared = await prepareBuild(out);
      process.stdout.write(`luxel sign --prepare: ${prepared.files} build files, ${prepared.served} served files; wrote unsigned provenance\n`);
    } else if (options.command === 'sign') {
      const signed = await signBuild(out, signingKey);
      process.stdout.write(`luxel sign: ${signed.files} build files, ${signed.served} served files; build digest ${signed.digest}\n`);
    } else if (options.command === 'verify') {
      const checked = await verifyBuild(out, process.env['LUXEL_PROVENANCE_KEYS']);
      if (checked.problems.length) {
        process.stderr.write(`${checked.problems.map((p) => `  ${p}`).join('\n')}\nluxel verify: failed — ${checked.problems.length} problem(s)\n`);
        process.exit(1);
      }
      process.stdout.write(`luxel verify: ok (level strict) — build digest ${checked.digest}\n`);
    } else {
      const kind = await revokeBuild(out, options.digest as string, options.actor);
      if (options.json) process.stdout.write(`${JSON.stringify({ digest: options.digest, store: kind, actor: options.actor ?? 'unset' })}\n`);
      else process.stdout.write(`luxel revoke: ${(options.digest as string).slice(0, 12)}… revoked in the ${kind} list\n`);
      if (!options.actor) process.stderr.write('luxel revoke: no --actor <label> was given: recorded as "unset". A later release will require it.\n');
    }
    process.exit(0);
  } catch (error) {
    console.error(`luxel ${command}: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
} else {
  const { DevRefused, startDev } = await import('./dev.js');
  try {
    await startDev({ root: options.root, port: options.port, ...(options.host ? { host: options.host } : {}) });
  } catch (error) {
    // Sprint 10 (SEC-S10): never in production; any other failure to start is reported too.
    console.error(`luxel dev: ${error instanceof DevRefused ? 'refused' : 'could not start'}: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

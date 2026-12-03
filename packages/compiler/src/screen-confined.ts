// Sprint 12.3 (ADR-061 §2; disagreement 2 of docs/sprints/12.3-disagreements.md): where the screens'
// code runs at build time.
//
// The resolver rule (screen.ts) decides what the screens bundle contains: no server module's file is
// read, by any import. This module adds a second, independent refusal for code that reaches for a
// file some other way (the built-in loader through `process`, a computed address, a child process):
// the bundle is evaluated in ANOTHER Node process started with Node's permission model and nothing
// allowed. That process gets its whole program on standard input and an empty environment; Node
// refuses it file reads and writes, child processes, worker threads and native add-ons, and, where
// the permission model covers it (Node versions with --allow-net), the network. It gives back JSON.
// Measured on Node 22.12.0 (--experimental-permission: files, child processes, workers and add-ons
// refused; the network is NOT covered there) and on Node 26.13.1 (--permission: all of them refused).
//
// What this is not: Node documents its permission model as a guard against mistakes, not a sandbox
// for hostile code. A screen file is the project's own code. The claim is "the build does not read
// a server module through a screen file, by an import or by the usual ways around one", never
// "a hostile screen file is contained". Not covered: signals to other processes (process.kill).
//
// A Node with neither flag cannot build screens (LUXEL-E063): the build never evaluates a screen in
// its own process.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { diagnostic, type Location } from './diagnostics.js';
import type { Evaluation } from './screen-eval.js';

type Item = { id: string; file: string; at: Location };

/** The flag that turns this Node's permission model on (its name while it was experimental), or null. */
export const permissionFlag = (): string | null => ['--permission', '--experimental-permission'].find((flag) => process.allowedNodeEnvironmentFlags.has(flag)) ?? null;

/** The child's program without its input: this package's own evaluation code, in one script. Built once per process. */
let program: Promise<string> | undefined;
function childProgram(): Promise<string> {
  program ??= build({
    entryPoints: [fileURLToPath(new URL('./screen-child.js', import.meta.url))],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node22',
    logLevel: 'silent',
    legalComments: 'none',
    charset: 'utf8',
  }).then(
    (result) => result.outputFiles[0]?.text ?? '',
    (failure: unknown) => {
      program = undefined;
      throw failure;
    },
  );
  return program;
}

const TIMEOUT_MS = 120_000;
/** The most the build keeps of the child's answer (characters). */
const MAX_ANSWER = 256 * (1 << 20);

/** Runs `script` in the confined process; resolves with what it wrote between the two marks, or with why it wrote nothing. */
function runConfined(flag: string, script: string, mark: string): Promise<{ text: string } | { failed: string }> {
  return new Promise((done) => {
    // No environment (on Windows, the one variable Node itself needs), so nothing of the build's is inherited.
    const env: Record<string, string> = process.platform === 'win32' && process.env['SystemRoot'] ? { SystemRoot: process.env['SystemRoot'] } : {};
    const child = spawn(process.execPath, [flag, '-'], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    let err = '';
    let settled = false;
    const settle = (value: { text: string } | { failed: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      done(value);
    };
    const timer = setTimeout(() => settle({ failed: `no answer after ${TIMEOUT_MS / 1000} s` }), TIMEOUT_MS);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      out += chunk;
      const start = out.indexOf(mark);
      // What a screen prints is not kept: before the answer starts, only the tail that could hold the start of the mark.
      if (start < 0) out = out.slice(-mark.length);
      else if (out.length - start > MAX_ANSWER) return settle({ failed: `its answer is larger than ${MAX_ANSWER / (1 << 20)} MiB` });
      const end = start < 0 ? -1 : out.indexOf(mark, start + mark.length);
      // The answer is complete: the process is not waited for (a timer a screen left would keep it alive).
      if (end >= 0) settle({ text: out.slice(start + mark.length, end) });
    });
    child.stderr.on('data', (chunk: string) => {
      if (err.length < 4096) err += chunk;
    });
    child.on('error', (failure) => settle({ failed: failure.message }));
    child.on('close', (code, signal) => settle({ failed: `the process ended (${signal ?? `exit ${code}`}) without an answer${err.trim() ? `: ${err.trim().split('\n').slice(-3).join(' | ')}` : ''}` }));
    child.stdin.on('error', () => {});
    child.stdin.end(script);
  });
}

/** Evaluates the screens bundle in the confined process (screen-eval.ts runs there and gives JSON). */
export async function evaluateConfined(code: string, items: readonly Item[]): Promise<Evaluation> {
  const at: Location = { file: items[0]?.file ?? 'luxel.config.ts', line: 1, column: 1 };
  const flag = permissionFlag();
  if (!flag) return { ok: false, diagnostics: [diagnostic('LUXEL-E063', at, `This Node (${process.version}) has no permission model, and screen files are evaluated only in a process confined by it.`, 'Build with a Node that has --permission (or --experimental-permission): every Node version Luxel supports has one.')] };
  const mark = randomBytes(24).toString('hex');
  const script = `globalThis[Symbol.for('luxel.screens-input')] = ${JSON.stringify(JSON.stringify({ mark, code, items }))};\n${await childProgram()}`;
  const ran = await runConfined(flag, script, mark);
  const refuse = (why: string): Evaluation => ({
    ok: false,
    diagnostics: [diagnostic('LUXEL-E019', at, `The screens could not be evaluated: ${why}.`, 'A screen file is evaluated once, at build time, in a separate Node process with no access to files or other processes. Top-level code that ends the process, never returns or needs any of those belongs inside a handler.')],
  });
  if ('failed' in ran) return refuse(ran.failed);
  let answer: unknown;
  try {
    answer = JSON.parse(ran.text);
  } catch {
    return refuse('its answer is not JSON');
  }
  if (typeof answer !== 'object' || answer === null) return refuse('its answer has the wrong shape');
  if (typeof (answer as { crashed?: unknown }).crashed === 'string') return refuse((answer as { crashed: string }).crashed);
  if (typeof (answer as { ok?: unknown }).ok !== 'boolean') return refuse('its answer has the wrong shape');
  return answer as Evaluation;
}

// The luxel command: `luxel build` (text and --json, exit codes) and `luxel dev` (build, serve,
// rebuild on save, reload event, last good build kept on a failed rebuild).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, cpSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startDev } from '../src/dev.js';

const ROOT = join(import.meta.dirname, '..', '..', '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const SOURCE = join(ROOT, 'packages', 'cli', 'test', 'dev-app');
const CORPUS = join(ROOT, 'packages', 'compiler', 'test', 'project');

function copyApp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'luxel-cli-'));
  cpSync(SOURCE, dir, { recursive: true });
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'), 'dir');
  return dir;
}

const run = (args: string[], cwd: string) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });

test('signing key guard refuses build, check and dev before dispatch and still allows keygen', async (t) => {
  const dir = copyApp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env['LUXEL_SIGNING_KEY'];
  const run = (args: string[], signingKey?: string) => {
    const stdout = join(dir, 'stdout');
    const stderr = join(dir, 'stderr');
    const out = openSync(stdout, 'w');
    const err = openSync(stderr, 'w');
    try {
      const child = spawnSync(process.execPath, [CLI, ...args], {
        cwd: dir, timeout: 30_000, stdio: ['ignore', out, err],
        env: { ...env, LUXEL_ENV: 'development', ...(signingKey === undefined ? {} : { LUXEL_SIGNING_KEY: signingKey }) },
      });
      assert.ifError(child.error);
      return { status: child.status, stdout: readFileSync(stdout, 'utf8'), stderr: readFileSync(stderr, 'utf8') };
    } finally {
      closeSync(out);
      closeSync(err);
    }
  };
  const key = 'test-signing-key';
  const refusal = (command: string, stderr: string) => {
    assert.match(stderr, new RegExp(`luxel ${command}: refused: LUXEL_SIGNING_KEY is set`));
    assert.ok(!stderr.includes(key));
  };
  await t.test('build', () => {
    const refused = run(['build'], key);
    assert.equal(refused.status, 1, refused.stderr);
    refusal('build', refused.stderr);
    assert.throws(() => readFileSync(join(dir, 'out', '.luxel', 'build.json')), { code: 'ENOENT' });
  });
  const built = run(['build']);
  assert.equal(built.status, 0, built.stderr);
  assert.match(built.stdout, /luxel build: 1 views/);
  await t.test('check', () => {
    const checked = run(['check', '--out', 'out']);
    assert.equal(checked.status, 0, checked.stderr);
    assert.match(checked.stdout, /luxel check: ok/);
    const refused = run(['check', '--out', 'out'], '');
    assert.equal(refused.status, 1, refused.stderr);
    refusal('check', refused.stderr);
  });
  await t.test('dev', () => {
    // Stop the fixture after the dev build evaluates its config, before starting a listener.
    const marker = join(dir, 'dev-config-ran');
    appendFileSync(join(dir, 'luxel.config.ts'), `\nimport { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'evaluated');\nprocess.exit(0);\n`);
    const control = run(['dev']);
    assert.equal(control.status, 0, control.stderr);
    assert.equal(readFileSync(marker, 'utf8'), 'evaluated');
    rmSync(marker);
    const refused = run(['dev'], key);
    assert.equal(refused.status, 1, refused.stderr);
    refusal('dev', refused.stderr);
    assert.equal(existsSync(marker), false);
  });
  await t.test('keygen', () => {
    for (const signingKey of [undefined, key]) {
      const generated = run(['keygen'], signingKey);
      assert.equal(generated.status, 0, generated.stderr);
      assert.match(generated.stdout, /LUXEL_SIGNING_KEY=k1:[A-Za-z0-9_-]{43}/);
    }
  });
});

test('luxel build: exit 0, files written; --json lists the outputs and their hashes', () => {
  const dir = copyApp();
  try {
    const text = run(['build'], dir);
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /luxel build: 1 views, \d+ files →/);
    const json = run(['build', '--json'], dir);
    assert.equal(json.status, 0);
    const report = JSON.parse(json.stdout) as { ok: boolean; errors: number; diagnostics: unknown[]; outputs: Record<string, string> };
    assert.equal(report.ok, true);
    assert.equal(report.errors, 0);
    assert.match(report.outputs['manifests/hello.json'] ?? '', /^sha256-[A-Za-z0-9+/]{43}=$/);
    assert.ok(readFileSync(join(dir, 'out', 'luxel.config.json'), 'utf8').includes('"projection": "slots"'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('luxel build: exit 1 with diagnostics in text and in JSON; usage errors exit 2', () => {
  const text = run(['build', '--root', CORPUS], ROOT);
  assert.equal(text.status, 1);
  assert.match(text.stderr, /src\/views\/e001-onclick\.view\.tsx:8:7 - error LUXEL-E001 \(no-function-handler\)/);
  assert.match(text.stderr, /suggestion: Logic runs on the server/);
  const json = run(['build', '--json', '--root', CORPUS], ROOT);
  assert.equal(json.status, 1);
  const report = JSON.parse(json.stdout) as { ok: boolean; errors: number; diagnostics: Record<string, unknown>[] };
  assert.equal(report.ok, false);
  assert.ok(report.errors >= 15);
  const first = report.diagnostics.find((d) => d['code'] === 'LUXEL-E001');
  assert.deepEqual(Object.keys(first ?? {}).sort(), ['code', 'column', 'file', 'line', 'message', 'rule', 'severity', 'suggestion']);
  assert.equal(run(['deploy'], ROOT).status, 2);
  assert.equal(run(['build', '--nope'], ROOT).status, 2);
});

test('luxel dev: serves the filled page with the reload script, rebuilds on save and sends "reload"', async () => {
  const dir = copyApp();
  const lines: string[] = [];
  const dev = await startDev({ root: dir, port: 0, log: (l) => lines.push(l) });
  try {
    const page = await fetch(`http://127.0.0.1:${dev.port}/dom/hello`);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /Hola desde el servidor/);
    assert.match(html, /<script src="\/_luxel\/dev\/reload\.js" integrity="sha256-[^"]+"><\/script><\/body>/);
    const csp = page.headers.get('content-security-policy') ?? '';
    const hash = /reload\.js" integrity="(sha256-[^"]+)"/.exec(html)?.[1] as string;
    assert.ok(csp.includes(`'${hash}'`), 'the dev script hash is allowed by the page CSP');
    const script = await (await fetch(`http://127.0.0.1:${dev.port}/_luxel/dev/reload.js`)).text();
    assert.match(script, /EventSource\('\/_luxel\/dev\/events'\)/);

    // Listen for the reload event, then change the view.
    const controller = new AbortController();
    const events = await fetch(`http://127.0.0.1:${dev.port}/_luxel/dev/events`, { signal: controller.signal });
    const reader = (events.body as ReadableStream<Uint8Array>).getReader();
    const reload = (async () => {
      let seen = '';
      while (!seen.includes('data: reload')) seen += new TextDecoder().decode((await reader.read()).value);
      return true;
    })();
    const view = join(dir, 'src', 'views', 'hello.view.tsx');
    const built = dev.nextBuild();
    writeFileSync(view, readFileSync(view, 'utf8').replace('>Hola</Text>', '>Hola de nuevo</Text>'));
    assert.equal(await built, true);
    assert.equal(await reload, true);
    controller.abort();
    assert.match(await (await fetch(`http://127.0.0.1:${dev.port}/dom/hello`)).text(), /Hola de nuevo/);

    // Sprint 10: a broken save shows its diagnostics ON THE PAGE (escaped, under its own CSP) and
    // in the terminal; the next good save serves the view again. The page's API keeps working.
    const failed = dev.nextBuild();
    writeFileSync(view, readFileSync(view, 'utf8').replace('<Action id="wave"', '<Action id="wave" onClick={() => 1}'));
    assert.equal(await failed, false);
    assert.ok(lines.some((l) => l.includes('LUXEL-E001')));
    const broken = await fetch(`http://127.0.0.1:${dev.port}/dom/hello`);
    const shown = await broken.text();
    assert.equal(broken.status, 500);
    assert.match(shown, /LUXEL-E001/);
    assert.doesNotMatch(shown, /Action id=|onClick/, 'the source line is not shown (raw or escaped)');
    assert.doesNotMatch(shown.replace(/<script src="\/_luxel\/dev\/reload\.js"[^>]*><\/script>/, ''), /<Action|<script/, 'no markup from the source');
    assert.match(broken.headers.get('content-security-policy') ?? '', /default-src 'none'.*require-trusted-types-for 'script'/);
    // Cover fix NB3 (allowlist logging): codes, severities and counts only, in the terminal and on the page; never a
    // path, a message or a source line.
    const said = lines.join('\n');
    assert.match(said, /luxel dev: \d+ error\(s\), \d+ warning\(s\): .*LUXEL-E001 error x1/);
    assert.ok(!/hello\.view\.tsx|src\/views|onClick|no-function-handler/.test(said), said);
    assert.match(shown, /\d+ error\(s\), \d+ warning\(s\): .*LUXEL-E001 error x1/);
    assert.ok(!/hello\.view\.tsx|src\/views|onClick|no-function-handler/.test(shown), 'no path, rule, message or source line on the page');
    const fixed = dev.nextBuild();
    writeFileSync(view, readFileSync(view, 'utf8').replace(' onClick={() => 1}', ''));
    assert.equal(await fixed, true);
    assert.match(await (await fetch(`http://127.0.0.1:${dev.port}/dom/hello`)).text(), /Hola de nuevo/);
  } finally {
    await dev.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Sprint 12.3: a screen file holds its handlers, and Node caches the server bundle by URL. A handler
// edited in a screen file runs only in a new host process; a stylesheet change keeps the process.
/**
 * A fixture app under `luxel dev`, and its sign-in form sent empty: the handler's first check answers
 * it with a message, which travels as its index in the declaration (0 is `missing`, 1 is `invalid`).
 * So the answer says which handler code the host process is running.
 */
const MISSING = [0];
const INVALID = [1];
async function devApp(fixture: 'screen-app' | 'classic-app', prepare?: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), `luxel-cli-${fixture}-`));
  cpSync(join(ROOT, 'tests', 'fixtures', fixture), dir, { recursive: true });
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'), 'dir');
  prepare?.(dir);
  const lines: string[] = [];
  const dev = await startDev({ root: dir, port: 0, log: (l) => lines.push(l) });
  const origin = `http://127.0.0.1:${dev.port}`;
  const browser = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
  const version = (JSON.parse(readFileSync(join(dir, 'manifests', 'login.json'), 'utf8')) as { vsa: string }).vsa;
  // Where the sign-in handler is written, and its line for the empty form.
  const handler = join(dir, ...(fixture === 'screen-app' ? ['src', 'screens', 'login.screen.tsx'] : ['server', 'events.ts']));
  const [before, after] = fixture === 'screen-app' ? ['ctx.message.missing()', 'ctx.message.invalid()'] : ["ctx.message('missing')", "ctx.message('invalid')"];
  const css = join(dir, 'src', 'styles.css');
  const styles = readFileSync(css, 'utf8');
  /** Runs `change` and waits for the build it causes. */
  const save = async (change: () => void): Promise<boolean> => {
    const next = dev.nextBuild();
    change();
    return next;
  };
  return {
    dir,
    lines,
    /** The last "built in" line of the log. */
    built: () => lines.filter((l) => l.includes('luxel dev: built in')).at(-1) ?? '',
    emptySignIn: async () => {
      const form = (await (await fetch(`${origin}/_luxel/view/login`, { headers: browser })).json()) as { viewToken: string; stateVersion: number };
      const answer = await fetch(`${origin}/_luxel/event`, {
        method: 'POST',
        headers: { ...browser, Origin: origin, 'Content-Type': 'application/json', Avt: form.viewToken },
        body: JSON.stringify([version, 'login', 0, form.stateVersion, [' ', 'x']]),
      });
      return ((await answer.json()) as { m?: unknown }).m;
    },
    /** The handler now answers the empty form with its other message. */
    editHandler: () =>
      save(() => {
        const source = readFileSync(handler, 'utf8');
        const edited = source.replace(`return ctx.reject('VALIDATION', ${before});`, `return ctx.reject('VALIDATION', ${after});`);
        assert.notEqual(edited, source, 'the fixture has the handler line');
        writeFileSync(handler, edited);
      }),
    restyle: () => save(() => writeFileSync(css, `${readFileSync(css, 'utf8')}\nh1 { letter-spacing: 0; }\n`)),
    removeStyles: () => save(() => rmSync(css)),
    restoreStyles: () => save(() => writeFileSync(css, styles)),
    close: async () => {
      await dev.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('luxel dev: a handler edited in a screen file is the code that runs next; a CSS change keeps the host process', async () => {
  const app = await devApp('screen-app');
  try {
    assert.deepEqual(await app.emptySignIn(), MISSING);

    // The control first: a stylesheet change is no server change, and the host is reloaded in place.
    assert.equal(await app.restyle(), true);
    assert.match(app.built(), /host reloaded/, app.built());
    assert.deepEqual(await app.emptySignIn(), MISSING);

    assert.equal(await app.editHandler(), true);
    assert.match(app.built(), /host restarted/, app.built());
    assert.deepEqual(await app.emptySignIn(), INVALID, 'the edited handler answers');

    // And the process that loaded it is kept by the next change that is not server code.
    assert.equal(await app.restyle(), true);
    assert.match(app.built(), /host reloaded/, app.built());
    assert.deepEqual(await app.emptySignIn(), INVALID);
  } finally {
    await app.close();
  }
});

// Blind review of Sprint 12.3: a build that fails after bundling the handlers must not use up the
// fact that they changed. The host is compared with the bundle IT loaded, in both forms of an app.
for (const fixture of ['screen-app', 'classic-app'] as const) {
  test(`luxel dev (${fixture}): a handler edited while the build is broken runs once the build is fixed`, async () => {
    const app = await devApp(fixture);
    try {
      assert.deepEqual(await app.emptySignIn(), MISSING);

      // The build breaks (a stylesheet of the configuration is gone), then the handler is edited: that
      // build bundles the new handler and fails all the same. The host keeps serving the last good build.
      assert.equal(await app.removeStyles(), false);
      assert.equal(await app.editHandler(), false);
      assert.match(app.lines.join('\n'), /LUXEL-E024/);

      // Only the break is fixed. The handlers are the same bytes as in the failed build, and new to the host.
      assert.equal(await app.restoreStyles(), true);
      assert.match(app.built(), /host restarted/, app.built());
      assert.deepEqual(await app.emptySignIn(), INVALID, 'the edited handler answers');
    } finally {
      await app.close();
    }
  });
}

test('luxel dev: a host that does not start leaves the old one serving; the next good start loads the handler it missed', async () => {
  // The bindings refuse to load while a marker file exists. The marker is outside the app, so that
  // making and removing it is no change `luxel dev` sees: only the host's start depends on it.
  const marker = join(mkdtempSync(join(tmpdir(), 'luxel-cli-marker-')), 'no-start');
  const app = await devApp('screen-app', (dir) => {
    const bindings = join(dir, 'server', 'bindings.mjs');
    writeFileSync(bindings, `import { existsSync } from 'node:fs';\nif (existsSync(${JSON.stringify(marker)})) throw new Error('bindings: no start');\n${readFileSync(bindings, 'utf8')}`);
  });
  try {
    assert.deepEqual(await app.emptySignIn(), MISSING);

    // The build is good and needs a new process, which fails to start.
    writeFileSync(marker, '');
    assert.equal(await app.editHandler(), false);
    assert.match(app.lines.join('\n'), /luxel-host could not start the build:\nLUXEL-S030 \(bindings-invalid\); see docs\/guide\/reference\/start-up-codes\.md/);
    assert.doesNotMatch(app.lines.join('\n'), /bindings: no start/, 'never the exception\'s message (allowlist logging)');
    assert.deepEqual(await app.emptySignIn(), MISSING, 'the host that was running still answers');

    // The cause is gone. The next build has the same handlers as the one that did not start, and
    // no process has loaded them yet: a new one does.
    rmSync(marker);
    assert.equal(await app.restyle(), true);
    assert.match(app.built(), /host restarted/, app.built());
    assert.deepEqual(await app.emptySignIn(), INVALID, 'the edited handler answers');
  } finally {
    await app.close();
    rmSync(join(marker, '..'), { recursive: true, force: true });
  }
});

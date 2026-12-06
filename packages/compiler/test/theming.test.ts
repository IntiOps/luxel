import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { addHtml, emptyVocabulary, viewCss } from '../src/css.js';
import { buildProject } from '../src/index.js';

function extract(...stylesheets: string[]): Promise<string> {
  const vocabulary = emptyVocabulary();
  addHtml(vocabulary, '<p class="card"></p>');
  return viewCss(stylesheets, vocabulary);
}

test('root tokens are kept for case-insensitive var() calls in kept rules', async () => {
  const css = await extract(':root { color-scheme: light dark; --ink: black } .card { color: VAR(--ink) }');
  assert.match(css, /:root\{color-scheme:light dark;--ink:\s*black\s*\}/);
  assert.match(css, /\.card\{color:VAR\(--ink\)\}/i);
});

test('tokens mentioned only in a dropped selector, string or unused keyframes are dropped', async () => {
  const css = await extract(`
    :root { --ink: black; --unused: red; --missing: red; --quoted: red; --idle: red }
    .card { color: var(--ink); content: "var(--quoted)" }
    .missing { color: var(--missing) }
    @keyframes idle { to { color: var(--idle) } }
  `);
  assert.match(css, /--ink:\s*black/);
  assert.doesNotMatch(css, /--(?:unused|missing|quoted|idle):|\.missing|@keyframes/);
});

test('token dependencies stay live through nested fallbacks and cycles', async () => {
  const css = await extract(`
    :root {
      --label: "a;b" VAR(--alias, var(--fallback));
      --alias: var(--cycle);
      --cycle: var(--alias);
      --fallback: "label";
      --unused: var(--dead-end);
      --dead-end: "unused";
    }
    .card { content: var(--label) }
  `);
  assert.match(css, /--label:\s*"a;b" VAR\(--alias,\s*var\(--fallback\)\)/i);
  assert.match(css, /--alias:\s*var\(--cycle\)/);
  assert.match(css, /--cycle:\s*var\(--alias\)/);
  assert.match(css, /--fallback:\s*"label"/);
  assert.doesNotMatch(css, /--unused|--dead-end/);
});

test('dark-mode overrides retain only tokens used by the page', async () => {
  const css = await extract(`
    :root { --ink: black }
    @MEDIA (prefers-color-scheme: dark) { :root { --ink: white; --unused: red } }
    .card { color: var(--ink) }
  `);
  assert.match(css, /:root\{--ink:\s*black\s*\}/);
  assert.match(css, /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{\s*--ink:\s*white\s*\}\s*\}/i);
  assert.doesNotMatch(css, /--unused/);
});

test('escaped and non-ASCII token names resolve across stylesheets', async () => {
  const css = await extract(String.raw`:root { --caf\e9: black; --CAFÉ: red }`, '.card { color: var(--café) }');
  assert.match(css, /:root\{--café:\s*black\}/);
  assert.match(css, /\.card\{color:var\(--café\)\}/);
  assert.doesNotMatch(css, /--CAFÉ/);
});

test('supports blocks keep tokens and an emptied named layer still establishes order', async () => {
  const css = await extract(`
    @layer theme { :root { --unused: gray } }
    @layer base { .card { color: black } }
    @layer theme { @supports (color: light-dark(black, white)) {
      :root { --ink: white }
      .card { color: var(--ink) }
    } }
  `);
  assert.match(css, /^@layer theme;@layer base\{/);
  assert.match(css, /@layer theme\{@supports[^{]+\{:root\{--ink:\s*white\s*\}\.card\{color:var\(--ink\)\}\}\}/);
  assert.doesNotMatch(css, /--unused/);
});

test('light-dark() keeps both arms intact when an unread value contains semicolons', async () => {
  const css = await extract(`
    :root { --unused: "drop; this"; --day: black; --night: white }
    .card { color: light-dark(var(--day), var(--night)) }
  `);
  assert.match(css, /--day:\s*black;--night:\s*white/);
  assert.match(css, /color:light-dark\(var\(--day\),var\(--night\)\)/);
  assert.doesNotMatch(css, /--unused|drop|this/);
});

test('kept animations and renderer variables also keep the tokens they read', async () => {
  const css = await extract(`
    :root { --luxel-stroke: var(--stroke); --stroke: blue; --opacity: .5 }
    .card { animation: fade 1s }
    @keyframes fade { to { opacity: var(--opacity) } }
  `);
  assert.match(css, /--luxel-stroke:\s*var\(--stroke\);--stroke:\s*blue;--opacity:\s*\.5/);
  assert.match(css, /@keyframes fade\{to\{opacity:var\(--opacity\)\}\}/);
});

test('animation var() fallbacks keep named keyframes and their tokens', async () => {
  const css = await extract(`
    :root { --opacity: .5; --scale: 2; --idle: .8 }
    .card {
      animation: var(--motion, fade 1s steps(2, jump-end)), VAR(--other, var(--name, "grow") 1s);
    }
    @keyframes fade { to { opacity: var(--opacity) } }
    @keyframes grow { to { scale: var(--scale) } }
    @keyframes jump-end { to { opacity: var(--idle) } }
  `);
  assert.match(css, /--opacity:\s*\.5;--scale:\s*2/);
  assert.match(css, /@keyframes fade\{to\{opacity:var\(--opacity\)\}\}/);
  assert.match(css, /@keyframes grow\{to\{scale:var\(--scale\)\}\}/);
  assert.doesNotMatch(css, /@keyframes jump-end|--idle/);
});

test('an unquoted URL shields opening brackets, braces and semicolons', async () => {
  const css = await extract(':root{--image:url(/assets/icon[{;.png);--ink:black;--unused:red}.card{background:var(--image);color:var(--ink)}');
  assert.match(css, /:root\{--image:\s*url\([^;]*\[\{;\.png["']?\);--ink:\s*black\}/);
  assert.doesNotMatch(css, /--unused/);
});

test('an at-keyword named url preserves the surrounding rule boundaries', async () => {
  const css = await extract(':root{--unused:@url({(red)});--ink:black}.card{color:var(--ink,red)}');
  assert.equal(css, ':root{--ink:black}.card{color:var(--ink,red)}');
});

function nestedMedia(depth: number, body: string): string {
  return `${'@MEDIA all{'.repeat(depth)}${body}${'}'.repeat(depth)}`;
}

test('uppercase groups beyond the nesting limit fail with a coded stylesheet diagnostic', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'luxel-css-depth-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(new URL('../../../../tests/fixtures/theming-app/', import.meta.url), root, { recursive: true });
  await symlink(new URL('../../../../node_modules/', import.meta.url), join(root, 'node_modules'), 'dir');
  await writeFile(join(root, 'src', 'preview.css'), nestedMedia(3_000, '.theme-card{color:black}'));

  const result = await buildProject({ root });
  assert.equal(result.ok, false);
  assert.equal(result.files.size, 0);
  assert.deepEqual(result.diagnostics.map(({ code, file, message }) => ({ code, file, message })), [
    { code: 'LUXEL-E000', file: 'src/preview.css', message: 'CSS exceeds the limit of 64 nested group rules.' },
  ]);
  await assert.rejects(extract(nestedMedia(65, '.card{color:black}')), { code: 'LUXEL-E000' });

  const css = await extract(`${nestedMedia(64, ':root{--ink:black}')}.card{color:var(--ink)}`);
  assert.match(css, /:root\{--ink:\s*black\}/);
  assert.match(css, /\.card\{color:var\(--ink\)\}$/);
});

test('URL quotes and escapes shield delimiters and literal var() text', async () => {
  const css = await extract(String.raw`:root{--escaped:u\72l(/assets/icon\)[{.png);--quoted:url("/assets/var(--unused);{.png");--ink:black;--unused:red}.card{color:var(--ink);background:var(--quoted)}`);
  assert.match(css, /--ink:\s*black/);
  assert.match(css, /--quoted:\s*url\(/);
  assert.doesNotMatch(css, /--escaped:|--unused:/);
});

for (const { name, input, kept, dropped } of [
  {
    name: 'malformed custom property',
    input: ':root{--escaped!:var(--leak);--escaped:teal;--ink:black;--leak:red}.card{background:var(--plain);color:var(--ink)}',
    kept: /:root\{--a{4000}:\s*teal;--ink:\s*black\}/,
    dropped: /--leak:\s*red|!:\s*var\(--leak\)/,
  },
  {
    name: 'malformed var() argument',
    input: ':root{--escaped:purple;--ink:black;--leak:red}.card{color:var(--escaped!,var(--leak));background:var(--ink)}',
    kept: /:root\{--ink:\s*black\}/,
    dropped: /--leak:\s*red|--a{4000}:\s*purple/,
  },
]) {
  test(`a long hex-escaped ${name} keeps neither its declaration nor its dependency`, async () => {
    const module = new URL('../src/css.js', import.meta.url).href;
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', String.raw`
      import { writeFileSync } from 'node:fs';
      import { addHtml, emptyVocabulary, viewCss } from ${JSON.stringify(module)};
      const vocabulary = emptyVocabulary();
      addHtml(vocabulary, '<p class="card"></p>');
      const css = process.argv[1].replaceAll('--escaped', '--' + '\\61'.repeat(4_000)).replace('--plain', '--' + 'a'.repeat(4_000));
      writeFileSync(1, await viewCss([css], vocabulary));
    `, input], { encoding: 'utf8', timeout: 3_000 });
    assert.doesNotMatch(stdout, dropped);
    assert.match(stdout, kept);
  });
}

test('a hash named url does not hide token references in the following parentheses', async () => {
  const css = await extract(String.raw`:root{--a:var(--primary,#url(var(--caf\e9)));--caf:red;--café:var(--a);--primary:green}.card{color:var(--a,red)}`);
  assert.match(css, /--a:\s*var\(--primary,#url\(var\(--café\)\)\)/);
  assert.match(css, /--café:\s*var\(--a\)/);
  assert.match(css, /--primary:\s*green/);
  assert.doesNotMatch(css, /--caf:/);
});

test('quoted animation names match keyframes under a case-insensitive at-rule', async () => {
  const css = await extract(`
    :root { --opacity: .5; --unused: .8 }
    .card { animation-name: "fade" }
    @KEYFRAMES fade { to { opacity: var(--opacity) } }
    @keyframes Fade { to { opacity: var(--unused) } }
  `);
  assert.match(css, /--opacity:\s*\.5/);
  assert.match(css, /@keyframes fade\{to\{opacity:var\(--opacity\)\}\}/i);
  assert.doesNotMatch(css, /@keyframes Fade|--unused/);
});

test('quoted keyframe names match animation identifiers with the same case', async () => {
  const css = await extract(`
    :root { --opacity: .5; --unused: .8 }
    .card { animation: fade 1s }
    @keyframes "fade" { to { opacity: var(--opacity) } }
    @keyframes "Fade" { to { opacity: var(--unused) } }
  `);
  assert.match(css, /--opacity:\s*\.5/);
  assert.match(css, /@keyframes (?:fade|"fade")\{to\{opacity:var\(--opacity\)\}\}/);
  assert.doesNotMatch(css, /--unused/);
});

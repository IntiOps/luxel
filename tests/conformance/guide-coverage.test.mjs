import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '../..');
const guide = join(root, 'docs/guide');
const packages = join(root, 'packages');
const entryPoints = [
  'packages/ui/src/index.ts',
  'packages/compiler/src/config.ts',
  'packages/server/src/index.ts',
  'packages/gateway/src/index.ts',
  'packages/postgres/src/index.ts',
  // Sprint 12.3 (D4): what a screen test imports from @luxel-framework/cli/test.
  'packages/cli/src/test/index.ts',
];

const fences = /^ {0,3}(`{3,}|~{3,})[^\n]*\n([\s\S]*?)^ {0,3}\1[ \t]*$/gm;
const codeSpans = /(?<!`)(`+)(?!`)([\s\S]*?)(?<!`)\1(?!`)/g;

function codeTokens(markdown) {
  const tokens = new Set();
  const visible = markdown.replaceAll(/<!--[\s\S]*?-->/g, '');
  const prose = visible.replace(fences, '\n');
  for (const [, , code] of [...visible.matchAll(fences), ...prose.matchAll(codeSpans)]) {
    for (const [token] of code.matchAll(/[$_\p{ID_Continue}]+/gu)) tokens.add(token);
  }
  return tokens;
}

test('the guide names the value exports of the app-facing source entry points', async () => {
  // esbuild resolves local re-exports and strips type-only exports without running package code.
  const { metafile } = await build({
    absWorkingDir: root,
    entryPoints,
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'esm',
    outdir: 'packages',
    write: false,
    metafile: true,
  });

  const docs = readdirSync(guide, { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile() && file.name.endsWith('.md'));
  const documented = new Set(docs.flatMap((file) =>
    [...codeTokens(readFileSync(join(file.parentPath, file.name), 'utf8'))]));

  const missing = [];
  for (const { entryPoint, exports } of Object.values(metafile.outputs)) {
    assert.ok(exports.length, `No value exports found in ${entryPoint}`);
    for (const name of exports) {
      if (!documented.has(name)) missing.push(`${entryPoint}: ${name}`);
    }
  }
  assert.deepEqual(missing, []);
});

function linkTargets(markdown) {
  const inline = /(?<!!)\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|((?:[^\s()]|\([^()\n]*\))+))(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?\s*\)/g;
  const definitions = /^ {0,3}\[[^\]\n]+\]:[ \t]*(?:\n[ \t]+)?(?:<([^>\n]+)>|(\S+))/gm;
  const html = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi;
  const prose = markdown.replace(fences, '\n').replaceAll(/<!--[\s\S]*?-->/g, '').replace(codeSpans, 'code');
  return [inline, definitions, html].flatMap((pattern) =>
    [...prose.matchAll(pattern)].map(([, ...groups]) => groups.find((group) => group !== undefined)));
}

function hasAnchor(markdown, anchor) {
  const slugs = new Set();
  const prose = markdown.replace(fences, '\n');
  for (const [, atx, setext] of prose.matchAll(/^ {0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$|^([^\n]+)\n(?:=+|-+)[ \t]*$/gm)) {
    const heading = (atx ?? setext).replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
    const slug = heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}_ -]/gu, '').replaceAll(' ', '-');
    let unique = slug;
    for (let suffix = 1; slugs.has(unique); suffix++) unique = `${slug}-${suffix}`;
    slugs.add(unique);
  }
  return slugs.has(anchor) || [...prose.matchAll(/\b(?:id|name)=["']([^"']+)["']/g)]
    .some(([, id]) => id === anchor);
}

test('each package README links to the guide and its relative links resolve', () => {
  const problems = [];
  for (const entry of readdirSync(packages, { withFileTypes: true })) {
    if (!entry.isDirectory() || !statSync(join(packages, entry.name, 'package.json'), { throwIfNoEntry: false })) continue;
    const file = join(packages, entry.name, 'README.md');
    const label = relative(root, file);
    let linksToGuide = false;
    for (const target of linkTargets(readFileSync(file, 'utf8'))) {
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target)) continue;
      const [path, fragment] = target.split('#', 2);
      const pathname = decodeURIComponent(path.split('?')[0]);
      const destination = pathname ? resolve(dirname(file), pathname) : file;
      const info = statSync(destination, { throwIfNoEntry: false });
      if (!info || (fragment && extname(destination) === '.md' &&
          !hasAnchor(readFileSync(destination, 'utf8'), decodeURIComponent(fragment)))) {
        problems.push(`${label}: broken link to ${target}`);
        continue;
      }
      const fromGuide = relative(guide, destination);
      if (info.isFile() && fromGuide.endsWith('.md') && !fromGuide.startsWith(`..${sep}`)) linksToGuide = true;
    }
    if (!linksToGuide) problems.push(`${label}: no link to a guide page`);
  }
  assert.deepEqual(problems, []);
});

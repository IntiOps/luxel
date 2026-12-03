#!/usr/bin/env node
// Applies the rename of the framework (Sprint 11, docs/migration-aegis-to-luxel.md) to a directory.
//
//   node scripts/rename-to-luxel.mjs --git [--dry]       this repository: tracked files, `git mv`,
//                                                        skipping scripts/history-exceptions.txt
//   node scripts/rename-to-luxel.mjs <dir> [--dry] [--keep <literal>]…
//                                                        any other tree (the internal pilot copy the
//                                                        measurement builds): every file except
//                                                        node_modules, .git and build outputs;
//                                                        each --keep literal is left as it is (a
//                                                        name the app does not own, such as a
//                                                        backend route `/aegis-api/v1`)
//
// The rule is one word, case kept: AEGIS → LUXEL, Aegis → Luxel, aegis → luxel. Both names have
// five letters, so no length changes. It covers every name in the migration table (packages, the
// CLI, environment variables, cookies, data-* attributes, file names, diagnostics, the endpoints
// `/_aegis/*`). Literals of the exceptions list are kept as they are. Binary files keep their
// content; their paths are renamed.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const OLD = /aegis/gi;
const swap = (s) => s.replace(OLD, (m) => (m === 'AEGIS' ? 'LUXEL' : m === 'Aegis' ? 'Luxel' : m === 'aegis' ? 'luxel' : m));

export function renameText(text, keep = []) {
  if (keep.length === 0) return swap(text);
  // Literals that must survive (for example the pilot application's branch name) are cut out and put back.
  const parts = [];
  let rest = text;
  const re = new RegExp(keep.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
  let last = 0;
  for (const m of rest.matchAll(re)) {
    parts.push(swap(rest.slice(last, m.index)), m[0]);
    last = m.index + m[0].length;
  }
  parts.push(swap(rest.slice(last)));
  rest = parts.join('');
  return rest;
}

export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      re += '.*';
      i += 1;
      if (glob[i + 1] === '/') i += 1;
    } else if (c === '*') re += '[^/]*';
    else re += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export function readExceptions(file) {
  const whole = [];
  const literal = [];
  for (const raw of readFileSync(file, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [glob, text] = line.split(' :: ');
    if (text) literal.push({ re: globToRegExp(glob.trim()), text: text.trim() });
    else whole.push(globToRegExp(glob.trim()));
  }
  return {
    isWhole: (path) => whole.some((re) => re.test(path)),
    literalsFor: (path) => literal.filter((l) => l.re.test(path)).map((l) => l.text),
  };
}

const isBinary = (buf) => buf.subarray(0, 8000).includes(0);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.next', '.astro', 'test-results', 'playwright-report']);

function walk(root, dir = root, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(root, join(dir, entry.name), out);
    } else if (entry.isFile()) out.push(relative(root, join(dir, entry.name)));
  }
  return out;
}

function main() {
  const args = process.argv.slice(2);
  const dry = args.includes('--dry');
  const git = args.includes('--git');
  const keep = args.flatMap((a, i) => (args[i - 1] === '--keep' ? [a] : []));
  const positional = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--keep');
  const root = git ? resolve(import.meta.dirname, '..') : resolve(positional[0] ?? '');
  if ((!git && (positional.length !== 1 || !existsSync(root))) || (git && keep.length > 0) || args.at(-1) === '--keep' || keep.some((k) => k === '' || k.startsWith('--'))) {
    console.error('usage: rename-to-luxel.mjs --git [--dry] | <dir> [--dry] [--keep <literal>]...');
    process.exit(2);
  }
  const exceptions = git ? readExceptions(join(root, 'scripts', 'history-exceptions.txt')) : { isWhole: () => false, literalsFor: () => keep };
  const files = git
    ? execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
    : walk(root);
  let changed = 0;
  let moved = 0;
  for (const path of files) {
    if (exceptions.isWhole(path)) continue;
    const abs = join(root, path);
    if (!existsSync(abs) || !statSync(abs).isFile()) continue;
    const buf = readFileSync(abs);
    if (!isBinary(buf)) {
      const text = buf.toString('utf8');
      const next = renameText(text, exceptions.literalsFor(path));
      if (next !== text) {
        changed += 1;
        if (!dry) writeFileSync(abs, next);
      }
    }
    const target = renameText(path, exceptions.literalsFor(path));
    if (target !== path) {
      moved += 1;
      if (dry) continue;
      mkdirSync(dirname(join(root, target)), { recursive: true });
      if (git) execFileSync('git', ['mv', path, target], { cwd: root });
      else renameSync(abs, join(root, target));
    }
  }
  console.log(`${dry ? 'would change' : 'changed'} ${changed} file(s), ${dry ? 'would move' : 'moved'} ${moved}`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) main();

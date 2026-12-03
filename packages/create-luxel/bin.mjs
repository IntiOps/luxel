#!/usr/bin/env node
// create-luxel <directory> [--packages <dir>] [--name <package name>]
//
// Copies the template into <directory> and writes its package.json.
//   npm create luxel@latest my-app          the @luxel-framework packages come from the npm registry, at
//                                           exactly this create-luxel's version (no range: a
//                                           prerelease would otherwise float to a later one)
//   create-luxel my-app --packages <dir>    they come from local tarballs (`npm run pack:local` in
//                                           the Luxel repository; or LUXEL_PACKAGES): nothing is
//                                           downloaded from the registry for @luxel-framework/*
// The template's other dependencies (Playwright, TypeScript) come from the registry either way.
//
// Exit codes: 0 created, 1 the target exists and is not empty or a tarball is missing, 2 usage.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGES = ['check', 'cli', 'compiler', 'gateway', 'protocol', 'runtime', 'server', 'ui'];
const USAGE = 'usage: npm create luxel@latest <directory>  (or: create-luxel <directory> [--packages <dir with the @luxel-framework tarballs>] [--name <package name>])';
const VERSION = JSON.parse(readFileSync(join(HERE, 'package.json'), 'utf8')).version;

const args = process.argv.slice(2);
let target;
let packages = process.env.LUXEL_PACKAGES;
let name;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--packages' && args[i + 1]) packages = args[++i];
  else if (args[i] === '--name' && args[i + 1]) name = args[++i];
  else if (!args[i].startsWith('-') && !target) target = args[i];
  else {
    console.error(USAGE);
    process.exit(2);
  }
}
if (!target) {
  console.error(USAGE);
  process.exit(2);
}
const dir = resolve(target);
name ??= basename(dir).toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '') || 'luxel-app';
if (!/^[a-z0-9][a-z0-9-]{0,213}$/.test(name)) {
  console.error(`create-luxel: "${name}" is not a valid package name`);
  process.exit(2);
}
if (existsSync(dir) && readdirSync(dir).length > 0) {
  console.error(`create-luxel: ${dir} exists and is not empty`);
  process.exit(1);
}

/** Semver precedence of two matched versions ([, major, minor, patch, prerelease]): negative when a comes first. */
function precedence(a, b) {
  // Numbers are compared as integers of any size (two long identifiers must not round to one value).
  const order = (x, y) => (BigInt(x) < BigInt(y) ? -1 : BigInt(x) > BigInt(y) ? 1 : 0);
  for (const i of [1, 2, 3]) if (order(a[i], b[i]) !== 0) return order(a[i], b[i]);
  if (a[4] === b[4]) return 0;
  if (a[4] === undefined) return 1;
  if (b[4] === undefined) return -1;
  const [x, y] = [a[4].split('.'), b[4].split('.')];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    if (x[i] === undefined) return -1;
    if (y[i] === undefined) return 1;
    const [nx, ny] = [/^\d+$/.test(x[i]), /^\d+$/.test(y[i])];
    if (nx && ny) {
      if (order(x[i], y[i]) !== 0) return order(x[i], y[i]);
      continue;
    }
    if (nx !== ny) return nx ? -1 : 1;
    return x[i] < y[i] ? -1 : 1;
  }
  return 0;
}

/** "@luxel-framework/x" → a file: spec to its tarball, or exactly this create-luxel's version on the registry. */
let spec;
if (packages) {
  const from = resolve(packages);
  const files = existsSync(from) ? readdirSync(from) : [];
  // A tarball as `npm pack` names it: the scope without "@", the package, the version (a release
  // `1.2.3` or a prerelease `1.2.3-beta.1`). When a directory holds several versions of one package,
  // the highest by semver precedence is taken (a prerelease comes before its release).
  // The version is a strict semver (no leading zero in a numeric part). A file named like a
  // tarball of the package with anything else in the place of the version is ignored, with a warning.
  const NUM = '(0|[1-9]\\d*)';
  const ID = '(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)';
  const ignored = [];
  const found = Object.fromEntries(
    PACKAGES.map((pkg) => {
      const named = new RegExp(`^luxel-framework-${pkg}-.*\\.tgz$`);
      const tarball = new RegExp(`^luxel-framework-${pkg}-${NUM}\\.${NUM}\\.${NUM}(?:-(${ID}(?:\\.${ID})*))?\\.tgz$`);
      const versions = [];
      for (const file of files) {
        const m = tarball.exec(file);
        if (m) versions.push({ file, m });
        else if (named.test(file)) ignored.push(file);
      }
      versions.sort((a, b) => precedence(a.m, b.m));
      return [pkg, versions.pop()?.file];
    }),
  );
  if (ignored.length) console.error(`create-luxel: ignored ${ignored.join(', ')} in ${from}: not a tarball name with a valid version`);
  const missing = PACKAGES.filter((pkg) => !found[pkg]);
  if (missing.length) {
    console.error(`create-luxel: no tarball for ${missing.map((m) => `@luxel-framework/${m}`).join(', ')} in ${from} (run npm run pack:local in the Luxel repository)`);
    process.exit(1);
  }
  spec = (pkg) => `file:${join(from, found[pkg])}`;
} else {
  spec = () => VERSION;
}

mkdirSync(dir, { recursive: true });
cpSync(join(HERE, 'template'), dir, { recursive: true });
renameSync(join(dir, '_gitignore'), join(dir, '.gitignore'));
const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
manifest.name = name;
manifest.dependencies = Object.fromEntries(PACKAGES.map((pkg) => [`@luxel-framework/${pkg}`, spec(pkg)]));
// The framework's packages depend on each other; every one of them resolves to the same tarball.
manifest.overrides = Object.fromEntries(PACKAGES.map((pkg) => [`@luxel-framework/${pkg}`, `$@luxel-framework/${pkg}`]));
writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);

process.stdout.write(`Created ${name} in ${dir}

Next:
  cd ${target}
  npm install
  npm run dev              # http://localhost:4321  (sign in as demo / demo-password)
  npm run build            # luxel build + luxel check
  npx playwright install chromium && npm run test:e2e

Guide: https://github.com/IntiOps/luxel/blob/main/docs/guide/getting-started.md
`);

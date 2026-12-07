// npm run pack:local [-- --out <dir>]
//
// Sprint 10: packs every framework package (and create-luxel) into tarballs, without publishing
// anything. The workspace packages depend on each other with `file:../x`; each is staged in a
// temporary directory with those ranges rewritten to the exact version of the package they name,
// and packed with `npm pack` from there. An app made by create-luxel then installs the tarballs
// (`file:` dependencies plus `overrides`, so every @luxel-framework package resolves to the same tarball).
//
// Run `npm run build` first: the tarballs carry the built `dist/`.
//
// Sprint 12: these are also the tarballs the release workflow publishes (`npm publish <tgz>
// --provenance`, .github/workflows/release.yml): the workspace keeps `file:` links (the examples
// workspace installs the packages through them), and the packed manifests carry the exact 0.1.0
// ranges. Each tarball gets the repository's LICENSE and NOTICE when the package has none.
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function normalizeModes(dir, bin) {
  const targets = typeof bin === 'string' ? [bin] : Object.values(bin ?? {});
  const binPaths = new Set(targets.filter((target) => typeof target === 'string')
    .map((target) => join(dir, posix.join('/', target.replaceAll('\\', '/')).slice(1))));

  function visit(directory) {
    chmodSync(directory, 0o755);
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) chmodSync(path, binPaths.has(path) ? 0o755 : 0o644);
    }
  }

  visit(dir);
}

function packLocal() {
  const ROOT = resolve(import.meta.dirname, '..');
  const outArg = process.argv.indexOf('--out');
  const OUT = resolve(outArg > 0 ? (process.argv[outArg + 1] ?? '.packs') : join(ROOT, '.packs'));
  const names = readdirSync(join(ROOT, 'packages')).filter((d) => existsSync(join(ROOT, 'packages', d, 'package.json')));
  const manifests = Object.fromEntries(names.map((d) => [d, JSON.parse(readFileSync(join(ROOT, 'packages', d, 'package.json'), 'utf8'))]));
  const versionOf = Object.fromEntries(Object.values(manifests).map((m) => [m.name, m.version]));

  mkdirSync(OUT, { recursive: true });
  for (const file of readdirSync(OUT)) if (file.endsWith('.tgz')) rmSync(join(OUT, file));
  const stage = mkdtempSync(join(tmpdir(), 'luxel-pack-'));
  const packed = [];
  try {
    for (const dir of names) {
      const manifest = structuredClone(manifests[dir]);
      if (manifest.private) continue;
      const from = join(ROOT, 'packages', dir);
      // Sprint 12: `files` may hold globs (`dist/luxel-*.js`) and exclusions (`!**/*.map`); npm pack
      // applies them. Each plain or glob entry must match something that exists.
      // LICENSE and NOTICE come from the repository root when the package has none (below).
      for (const required of (manifest.files ?? []).filter((f) => !f.startsWith('!') && f !== 'LICENSE' && f !== 'NOTICE')) {
        const slash = required.lastIndexOf('/');
        const [parent, leaf] = slash < 0 ? ['.', required] : [required.slice(0, slash), required.slice(slash + 1)];
        const pattern = new RegExp(`^${leaf.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`);
        const found = existsSync(join(from, parent)) && readdirSync(join(from, parent)).some((f) => pattern.test(f));
        if (!found) throw new Error(`${manifest.name}: ${required} is missing (run npm run build first)`);
      }
      for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
        for (const [dep, range] of Object.entries(manifest[field] ?? {})) {
          if (typeof range === 'string' && range.startsWith('file:')) {
            if (!versionOf[dep]) throw new Error(`${manifest.name}: ${dep} is not a workspace package`);
            manifest[field][dep] = versionOf[dep];
          }
        }
      }
      delete manifest.devDependencies;
      delete manifest.scripts;
      const to = join(stage, dir);
      // The whole package directory is staged (without node_modules); `files` decides what is packed.
      cpSync(from, to, { recursive: true, filter: (src) => !src.split(/[\\/]/).includes('node_modules') });
      // The license travels in every tarball: the package's own, or the repository's.
      for (const extra of ['LICENSE', 'NOTICE']) {
        if (!existsSync(join(to, extra)) && existsSync(join(ROOT, extra))) cpSync(join(ROOT, extra), join(to, extra));
      }
      // Build and install steps may chmod workspace files. Set modes in the copy and let npm keep
      // its existing file selection, order and timestamps.
      normalizeModes(to, manifest.bin);
      writeFileSync(join(to, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
      const file = execFileSync('npm', ['pack', '--silent', '--pack-destination', OUT], { cwd: to, encoding: 'utf8' }).trim().split('\n').pop();
      packed.push(`${manifest.name}@${manifest.version} → ${file}`);
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  process.stdout.write(`${packed.join('\n')}\n\n${packed.length} tarballs in ${OUT}\nNext: node packages/create-luxel/bin.mjs ../my-app --packages ${OUT}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) packLocal();

// Structural conformance (no browser):
//   1. examples/03-luxel contains no client code (CLAUDE.md lab rules, sprint 2 criterion).
//      Sprint 5: the app is now written as a framework user would (TSX views, luxel.config.ts,
//      a server contract). Those sources run only at build time, in Node; the rule allows them
//      at their fixed places and checks that nothing the host serves is executable except the
//      runtime (ADR-010);
//   2. the gateway has no per-renderer branch (H-PROTO evidence: code review, automated), and
//      the protocol core knows no renderer field (decision 6: layouts are capability extensions);
//   3. the runtime build takes no input from any app (decision 7, extended to every module by
//      decision 15): rebuilding from another working directory with an extra app present gives
//      the same hash for every module, and no module contains app strings.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, relative } from 'node:path';
import { test } from 'node:test';
import { validateExtensions, validateStaticManifest } from '@luxel-framework/protocol';
import { KNOWN_EXTENSIONS } from '@luxel-framework/protocol/ext';
import { buildApp, readHostConfig } from '@luxel-framework/gateway';

const ROOT = join(import.meta.dirname, '..', '..');
const APP = join(ROOT, 'examples', '03-luxel');

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else yield full;
  }
}

test('examples/03-luxel contains no client JavaScript', () => {
  const files = [...walk(APP)];
  assert.ok(files.length > 0);
  const allowed = new Set(['.json', '.svg', '.html', '.md', '.css']);
  // Build-time sources (Sprint 5): the views, the config and the server contract; server-only
  // outputs (Sprint 6: .luxel/, the handlers' types and bundle, never served — checked below).
  const buildTime = (name) =>
    name === 'luxel.config.ts' ||
    name === '.gitignore' ||
    /^src\/(views\/[a-z0-9-]+\.view|components\/[A-Za-z0-9-]+)\.tsx$/.test(name) ||
    /^server\/[a-z0-9-]+\.ts$/.test(name) ||
    /^\.luxel\/(server\.ts|events\.mjs|events\.json|build\.json)$/.test(name);
  for (const file of files) {
    const name = relative(APP, file).split('\\').join('/');
    if (buildTime(name)) continue;
    assert.ok(allowed.has(extname(file)), `${name}: only manifests, SVG templates, stylesheets, boot pages, config and build-time sources are allowed`);
    const text = readFileSync(file, 'utf8');
    if (extname(file) === '.html' || extname(file) === '.svg') {
      assert.doesNotMatch(text, /<script\b/i, `${name}: <script> element`);
      assert.doesNotMatch(text, /\son[a-z]+\s*=/i, `${name}: inline event handler`);
      assert.doesNotMatch(text, /javascript:/i, `${name}: javascript: URL`);
    }
    if (extname(file) === '.css') {
      // Stylesheets execute nothing, but they must not pull anything in either.
      assert.doesNotMatch(text, /@import|url\(|expression\(|behavior\s*:/i, `${name}: external reference or legacy script hook in CSS`);
    }
    if (extname(file) === '.svg') {
      assert.doesNotMatch(text, /<foreignObject\b/i, `${name}: foreignObject`);
      // A malformed template fails to decode and Visual silently paints without it.
      for (const comment of text.match(/<!--[\s\S]*?-->/g) ?? []) {
        assert.ok(!comment.slice(4, -3).includes('--'), `${name}: "--" inside an XML comment makes the SVG malformed`);
      }
      assert.match(text.trim(), /^<svg\b[\s\S]*<\/svg>$/, `${name}: one <svg> root`);
      assert.doesNotMatch(text, /(href|xlink:href)\s*=\s*["'](?!#)/i, `${name}: external reference`);
    }
  }
  // The only executable code a page receives is the runtime the host injects. Boot pages have
  // the placeholder; compiled slot templates (assets/*.html) are fragments without any script.
  for (const page of files.filter((f) => f.endsWith('.html'))) {
    if (relative(APP, page).startsWith('assets')) assert.doesNotMatch(readFileSync(page, 'utf8'), /<script\b|\{\{luxel:/i);
    else assert.match(readFileSync(page, 'utf8'), /\{\{luxel:runtime\}\}/);
  }
  // Everything the host publishes, checked as served: no JavaScript but the runtime.
  const { config, dir } = readHostConfig(join(APP, 'luxel.config.json'));
  const app = buildApp(config, dir);
  for (const [url, file] of app.assets) assert.doesNotMatch(file.type, /javascript/, `${url} is served as JavaScript`);
  // The only JavaScript served is the universal runtime modules (decision 15); .luxel/ is never served.
  for (const [url] of app.moduleFiles) assert.match(url, /^\/_luxel\/r\/luxel-[a-z]+\.[0-9a-f]{12}\.js$/);
  for (const file of Object.values(config.assets)) assert.ok(!file.startsWith('.luxel'), `${file}: a server-only output is published`);
  for (const manifest of readdirSync(join(APP, 'manifests'))) {
    const parsed = JSON.parse(readFileSync(join(APP, 'manifests', manifest), 'utf8'));
    // Asset references are resolved by the host; validate with a placeholder path.
    const resolved = JSON.parse(JSON.stringify(parsed).replace(/"asset:([^"]+?)(\.[a-z]+)"/g, '"/_luxel/a/$1.000000000000$2"'));
    const core = validateStaticManifest(resolved);
    assert.ok(core.ok, `${manifest}: ${JSON.stringify(core.ok ? [] : core.errors)}`);
    const result = validateExtensions(core.value, KNOWN_EXTENSIONS);
    assert.ok(result.ok, `${manifest}: ${JSON.stringify(result.ok ? [] : result.errors)}`);
  }
});

test('the gateway has no branch per renderer (H-PROTO)', () => {
  const dir = join(ROOT, 'packages', 'gateway', 'src');
  for (const file of readdirSync(dir)) {
    const code = readFileSync(join(dir, file), 'utf8')
      .split('\n')
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join('\n');
    if (file === 'host.ts') {
      // The host copies the variant's renderer setting from the config into the
      // boot page as an opaque string; it must never compare it.
      assert.doesNotMatch(code, /['"](dom|visual|visual-pure|render\.dom|render\.canvas|canvas|accessible|pure)['"]/, `${file}: renderer literal`);
      continue;
    }
    assert.doesNotMatch(code, /\b(dom|visual|canvas|renderer|render\.)\b/i, `${file} mentions a renderer`);
  }
});

test('the protocol core knows no renderer field (decision 6)', () => {
  // Renderer layouts live in capability extensions (packages/protocol/src/ext, VSA-0002/0003);
  // the core files may only carry them as opaque payloads.
  const dir = join(ROOT, 'packages', 'protocol', 'src');
  const coreFiles = readdirSync(dir).filter((f) => f.endsWith('.ts'));
  assert.ok(coreFiles.includes('validate.ts') && coreFiles.includes('messages.ts'));
  for (const file of coreFiles) {
    const code = readFileSync(join(dir, file), 'utf8')
      .split('\n')
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join('\n');
    assert.doesNotMatch(code, /\b(presentation|dom|canvas|visual|render\.[a-z]+|slots?|template|DomNode|VisualLayout)\b/i, `${file} mentions a renderer field`);
    assert.doesNotMatch(code, /from '\.\/ext\//, `${file} imports an extension grammar`);
  }
});

test('the runtime hash does not depend on any app (decision 7)', async () => {
  const runtimeDir = join(ROOT, 'packages', 'runtime');
  const shipped = JSON.parse(readFileSync(join(runtimeDir, 'dist', 'runtime-manifest.json'), 'utf8'));
  const { bundleRuntime } = await import(join(runtimeDir, 'build.mjs'));

  // Rebuild from another working directory, with another (fake) app lying around
  // and app-looking environment variables set.
  const elsewhere = mkdtempSync(join(tmpdir(), 'luxel-other-app-'));
  mkdirSync(join(elsewhere, 'manifests'));
  // The second real app (D-mini) lies around, with its manifest, template and stylesheet.
  for (const file of ['manifests/device-panel.json', 'src/canvas/device-panel.svg', 'pages/device-panel.html']) {
    mkdirSync(join(elsewhere, file, '..'), { recursive: true });
    writeFileSync(join(elsewhere, file), readFileSync(join(APP, file)));
  }
  writeFileSync(join(elsewhere, 'devices.css'), readFileSync(join(ROOT, 'examples', 'shared', 'device-panel', 'devices.css')));
  const cwd = process.cwd();
  const env = { ...process.env };
  try {
    process.chdir(elsewhere);
    process.env.LUXEL_APP = elsewhere;
    process.env.LUXEL_PG_SCHEMA = 'other_app';
    const { manifest, modules } = await bundleRuntime({ write: false });
    // Every module: the same hash as the shipped one, from another directory and environment.
    assert.deepEqual(Object.keys(manifest.modules).sort(), Object.keys(shipped.modules).sort());
    assert.ok(Object.keys(shipped.modules).length >= 4, 'core, canvas, bridge, dynamic (at least)');
    for (const module of modules) {
      assert.equal(module.info.sha256, shipped.modules[module.name].sha256, `${module.name}: same hash as the shipped module`);
      assert.equal(module.info.file, shipped.modules[module.name].file);
      const text = module.code.toString('utf8');
      for (const appString of [
        'Transferencia',
        'secure-transfer',
        'transfer.submit',
        'session.login',
        'Valeria',
        'Autorizar',
        'device-panel',
        'device.select',
        'device.restart',
        'Panel de dispositivos',
        'Reiniciar',
        'DEV-0',
        'Pago de',
        'account.balance',
      ]) {
        assert.ok(!text.includes(appString), `module ${module.name} contains app string "${appString}"`);
      }
      assert.ok(statSync(join(runtimeDir, 'dist', shipped.modules[module.name].file)).size === shipped.modules[module.name].bytes);
    }
  } finally {
    process.chdir(cwd);
    process.env = env;
    rmSync(elsewhere, { recursive: true, force: true });
  }
});

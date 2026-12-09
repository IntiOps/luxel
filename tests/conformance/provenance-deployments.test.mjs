import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { measureChecks, stageLab } from '../../examples/bench/provenance-cost.mjs';
import { assembleBrowserApp } from '../e2e/provenance-app.mjs';
import { ROOT } from '../helpers/template-app.mjs';
import { CLI_PATH, HOST_PATH, assembleFixture, command, copyDependencies, installFixture, success } from '../security/provenance-fixture.mjs';

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'luxel-provenance-deployments-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the browser fixture signs a standalone release with its own host and static login', async (t) => {
  const parent = scratch(t);
  const dir = join(parent, 'release');
  const tools = join(parent, 'tools');
  const key = await assembleBrowserApp(tools, dir);
  const provenance = JSON.parse(readFileSync(join(dir, '.luxel/provenance.json'), 'utf8'));
  assert.equal(provenance.format, 'luxel-provenance/2');
  assert.ok(lstatSync(join(dir, 'node_modules')).isDirectory());
  assert.ok(lstatSync(join(dir, HOST_PATH)).isFile());
  assert.ok(existsSync(join(tools, CLI_PATH)));
  assert.ok(!existsSync(join(dir, CLI_PATH)));
  assert.match(provenance.tree[HOST_PATH], /^sha256-/);
  assert.match(provenance.served['static:dom/login'], /^sha256-/);

  const report = await measureChecks(dir, key, 1);
  assert.equal(report.build.files, Object.values(provenance.tree).filter((entry) => entry.startsWith('sha256-')).length);
  assert.ok(report.build.files > Object.keys(provenance.files).length);
  assert.equal(report.build.served, Object.keys(provenance.served).length);
  for (const check of Object.values(report.inProcessMs)) {
    assert.ok(Number.isFinite(check.median) && check.median > 0);
    assert.equal(check.p95, check.median);
  }
});

test('the benchmark builds the lab with its shared code inside the release', async (t) => {
  const parent = scratch(t);
  const dir = join(parent, 'release');
  const dependencies = stageLab(dir);
  assert.ok(dependencies.includes('pg'));
  assert.ok(existsSync(join(dir, 'package-lock.json')));
  assert.ok(!existsSync(join(dir, '.luxel')));
  const sources = ['examples/03-luxel/node_modules', 'examples/node_modules', 'node_modules'].map((path) => join(ROOT, path));
  await assembleFixture(join(parent, 'tools'), dir, dependencies, { sources, env: { LUXEL_ENV: 'test' } });
  const config = JSON.parse(readFileSync(join(dir, 'luxel.config.json'), 'utf8'));
  assert.equal(resolve(dir, config.bindings), join(dir, 'shared/server/vsa/bindings.mjs'));
  assert.ok(existsSync(join(dir, config.bindings)));
});

test('the lab host loads the checked device-panel adapter', async (t) => {
  const dir = scratch(t);
  stageLab(dir);
  await installFixture(dir, ['@luxel-framework/cli']);
  const env = { LUXEL_ENV: 'test' };
  success(command([CLI_PATH, 'build'], dir, env));
  success(command(['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import { buildApp, loadViews, readHostConfig } from '@luxel-framework/gateway';
    const { config, dir } = readHostConfig('luxel.config.json');
    const { views } = await loadViews(config, dir, buildApp(config, dir));
    assert.ok(views.some(({ viewId }) => viewId === 'device-panel'));
  `], dir, env));
});

test('checked writes need a painted status in every projection', async (t) => {
  const dir = scratch(t);
  stageLab(dir);
  await installFixture(dir, ['@luxel-framework/cli']);
  const layoutPath = join(dir, 'src/canvas/device-panel.canvas.json');
  const layout = JSON.parse(readFileSync(layoutPath, 'utf8'));
  const build = () => command([CLI_PATH, 'build'], dir, { LUXEL_ENV: 'test' });
  delete layout.slots.summary;
  writeFileSync(layoutPath, JSON.stringify(layout));
  const painted = build();
  success(painted);
  assert.match(painted.stderr, /LUXEL-W001.*Zone "summary" has no Canvas slot/);

  await t.test('luxel check requires the status slot in the compiled DOM projection', () => {
    const config = JSON.parse(readFileSync(join(dir, 'luxel.config.json'), 'utf8'));
    const manifestPath = join(dir, config.views['device-panel'].manifest);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const { map, template } = manifest.extensions['projection.slots@1'];
    const mapPath = join(dir, config.assets[map.slice(6)]);
    const templatePath = join(dir, config.assets[template.slice(6)]);
    const slots = JSON.parse(readFileSync(mapPath, 'utf8'));
    const status = slots.slots.pop();
    assert.equal(status.zone, 'result');
    assert.equal(manifest.addresses.pop(), status.zone);
    const html = readFileSync(templatePath, 'utf8');
    const withoutStatus = html.replace(new RegExp(`<div[^>]*data-s="${status.slot}"[^>]*></div>`), '');
    assert.notEqual(withoutStatus, html);
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(mapPath, JSON.stringify(slots));
    writeFileSync(templatePath, withoutStatus);

    const checked = command([CLI_PATH, 'check'], dir);
    assert.equal(checked.status, 1, checked.stderr);
    assert.match(checked.stderr, /LUXEL-E074.*"device\.restart".*"result".*DOM slot/);
  });

  await t.test('the build requires the status slot in the Canvas layout shared by both Visual profiles', () => {
    delete layout.slots.result;
    writeFileSync(layoutPath, JSON.stringify(layout));
    const unpainted = build();
    assert.equal(unpainted.status, 1, unpainted.stderr);
    assert.match(unpainted.stderr, /LUXEL-E074.*"device\.restart".*"result".*Canvas/);
  });
});

test('checked writes require disjoint Canvas activation areas', async (t) => {
  const dir = scratch(t);
  stageLab(dir);
  await installFixture(dir, ['@luxel-framework/cli']);
  const viewPath = join(dir, 'src/views/device-panel.view.tsx');
  const contractPath = join(dir, 'server/contract.ts');
  const eventsPath = join(dir, 'server/events.ts');
  const layoutPath = join(dir, 'src/canvas/device-panel.canvas.json');
  writeFileSync(viewPath, readFileSync(viewPath, 'utf8').replace('<Notice id="result" />', '<Action id="inspect" event="device.inspect">Inspect</Action><Notice id="result" />'));
  const contract = readFileSync(contractPath, 'utf8').replace("      'device.restart':", "      'device.inspect': allow(CUSTOMER, { effect: 'read' }),\n      'device.restart':");
  writeFileSync(contractPath, contract);
  writeFileSync(eventsPath, `${readFileSync(eventsPath, 'utf8')}\nexport const deviceInspect = defineEvent(events.deviceInspect, async (_input, ctx) => ctx);\n`);

  const layout = JSON.parse(readFileSync(layoutPath, 'utf8'));
  // The slot touches the first two cells and occupies only their gap.
  layout.slots.inspect = { box: { x: 240, y: 108, w: 16, h: 40 } };
  const build = () => {
    writeFileSync(layoutPath, JSON.stringify(layout));
    return command([CLI_PATH, 'build'], dir, { LUXEL_ENV: 'test' });
  };
  success(build());
  success(command([CLI_PATH, 'check'], dir));

  await t.test('two collections overlap at the last possible grid cell', () => {
    const box = layout.slots.restart.box;
    layout.slots.restart.box = { ...box, x: 480, y: 540 };
    const result = build();
    layout.slots.restart.box = box;
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /LUXEL-E077.*"devices" cell 30.*"restart" cell 1/);
  });

  await t.test('an action slot overlaps a grid cell', () => {
    layout.slots.inspect.box.x = 239;
    const result = build();
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /LUXEL-E077.*"devices" cell 1.*"inspect"/);
  });

  await t.test('luxel check rejects overlap in the compiled manifest', () => {
    const manifestPath = join(dir, 'manifests/device-panel.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.extensions['render.canvas@1'].slots.inspect.box.x = 239;
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const result = command([CLI_PATH, 'check'], dir);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /LUXEL-E077.*"devices" cell 1.*"inspect"/);
  });

  await t.test('the same overlap builds without a checked write', () => {
    writeFileSync(contractPath, contract.replace("target: 'subject'", "target: 'own'"));
    success(build());
    success(command([CLI_PATH, 'check'], dir));
  });
});

test('the standalone install preserves parse5’s entities resolution and includes the app’s pg import', (t) => {
  const dir = scratch(t);
  const sources = [join(ROOT, 'examples/node_modules'), join(ROOT, 'node_modules')];
  copyDependencies(dir, ['@luxel-framework/postgres', 'entities', 'pg'], sources);
  success(command(['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import { parseFragment, serialize } from 'parse5';
    import pg from 'pg';
    assert.equal(serialize(parseFragment('&amp;')), '&amp;');
    assert.equal(typeof pg.Pool, 'function');
  `], dir));
  const app = createRequire(join(dir, 'package.json'));
  const workspace = createRequire(join(ROOT, 'examples/package.json'));
  for (const name of ['entities', 'pg']) {
    assert.deepEqual(readFileSync(app.resolve(name)), readFileSync(workspace.resolve(name)));
  }
  const appParser = createRequire(app.resolve('parse5'));
  const workspaceParser = createRequire(workspace.resolve('parse5'));
  assert.notEqual(app.resolve('entities'), appParser.resolve('entities'));
  assert.deepEqual(readFileSync(appParser.resolve('entities/decode')), readFileSync(workspaceParser.resolve('entities/decode')));
});

test('the production guide says only the host checks environment-dependent served bytes at start', () => {
  const guide = readFileSync(join(ROOT, 'docs/guide/production.md'), 'utf8').replace(/\s+/g, ' ');
  const note = guide.match(/`luxel verify` loads no app code[^.]+\./)?.[0] ?? '';
  assert.match(note, /served bytes that depend on the start environment.*static pages filled at start.*only by the host at start.*`LUXEL-S063`/);
});

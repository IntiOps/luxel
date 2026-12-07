import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildApp, createGateway, loadViews, readHostConfig } from '@luxel-framework/gateway';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';
import { parseViewKeys } from '../../packages/gateway/dist/src/view-token.js';
import { CLI, ROOT } from '../helpers/template-app.mjs';

const BUILT_BINDINGS = `
import { readFileSync } from 'node:fs';
import { createViewAdapters } from '@luxel-framework/server';
import { eventStore, formatMoney } from './bindings.mjs';
import { reportAdd, reportLoad, reportRefresh, reportSave, reportSync } from '../.luxel/events.mjs';
export { data } from './bindings.mjs';
export let views;
function adaptersFor(manifest) {
  return createViewAdapters({
    contract: JSON.parse(readFileSync(new URL('../.luxel/events.json', import.meta.url), 'utf8')).views,
    definitions: [reportAdd, reportLoad, reportRefresh, reportSave, reportSync],
    store: eventStore,
    formatMoney,
    manifest: () => manifest,
    isPublic: () => true,
  });
}
export function buildViews(manifest, indexedManifest) {
  const adapters = adaptersFor(manifest);
  const iteration = { reads: 0, calls: 0 };
  views = adapters;
  if (indexedManifest) {
    views = adaptersFor(indexedManifest);
    Object.defineProperty(views, Symbol.iterator, {
      get() {
        iteration.reads += 1;
        if (iteration.reads > 1) return undefined;
        return function () {
          iteration.calls += 1;
          return adapters.values();
        };
      },
    });
  }
  return { adapters, iteration };
}
`;

// Exercise the gateway's HTTP handler with in-process request and response streams.
function send(gateway, method, url, headers = {}, body) {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(body)]), {
    method, url, headers: { host: 'localhost', ...headers }, socket: { remoteAddress: '127.0.0.1' },
  });
  return new Promise((resolve) => {
    const res = Object.assign(new EventEmitter(), {
      req,
      writeHead(status, responseHeaders) {
        this.status = status;
        this.headers = responseHeaders;
        return this;
      },
      end(payload) {
        resolve({ status: this.status, headers: this.headers, body: String(payload) });
      },
    });
    assert.equal(gateway.handle(req, res), true);
  });
}

async function reportGateway(t, months, { adapterManifest = (manifest) => manifest, changingIterator = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'luxel-m1-adapter-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(join(ROOT, 'tests', 'fixtures', 'months-app'), root, { recursive: true });
  symlinkSync(join(ROOT, 'node_modules'), join(root, 'node_modules'), 'dir');
  const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 0, `luxel build failed:\n${run.stdout}${run.stderr}`);
  const previous = process.env.MONTHS_APP_MONTHS;
  process.env.MONTHS_APP_MONTHS = String(months);
  t.after(() => {
    if (previous === undefined) delete process.env.MONTHS_APP_MONTHS;
    else process.env.MONTHS_APP_MONTHS = previous;
  });

  const { config, dir } = readHostConfig(join(root, 'luxel.config.json'));
  delete config.events;
  config.bindings = 'server/built-bindings.mjs';
  const bindingPath = join(dir, config.bindings);
  writeFileSync(bindingPath, BUILT_BINDINGS);
  const app = buildApp(config, dir);
  const manifest = app.manifests.get('report').manifest;
  const bindings = await import(pathToFileURL(bindingPath).href);
  const session = { id: 's'.repeat(43), userId: 'test-user', csrfToken: 'c'.repeat(43) };
  const viewKeys = parseViewKeys(`m1:${Buffer.alloc(32, 1).toString('base64')}`);
  async function bind(adapterManifest, gatewayManifest, indexedManifest) {
    const { adapters: exported, iteration } = bindings.buildViews(adapterManifest, indexedManifest);
    const { views } = await loadViews(config, dir, app);
    const gatewayFor = (manifest) => createGateway({
      views,
      manifests: () => manifest,
      resolveSession: () => session,
      viewKeys,
      logger: () => {},
    });
    return { gateway: gatewayFor(gatewayManifest), gatewayFor, session, manifest: gatewayManifest, views, data: bindings.data, exported, iteration };
  }
  return { ...(await bind(adapterManifest(manifest), manifest, changingIterator ? manifest : undefined)), bind };
}

function looserManifest(manifest) {
  const looser = structuredClone(manifest);
  looser.zones.find(({ zoneId }) => zoneId === 'months').collection.maxItems += 1;
  return looser;
}

async function addMonthRequest({ gateway, session, manifest }) {
  const state = await send(gateway, 'GET', '/_luxel/view/report');
  assert.equal(state.status, 200, state.body);
  const { viewToken, stateVersion } = JSON.parse(state.body);
  const eventIndex = manifest.events.findIndex(({ event }) => event === 'report.add');
  const eventId = Buffer.alloc(16, 1).toString('base64url');
  return (target = gateway) => send(target, 'POST', '/_luxel/event', {
    origin: 'http://localhost', 'x-csrf-token': session.csrfToken, avt: viewToken, 'content-type': 'application/json',
  }, JSON.stringify([PROTOCOL_VERSION, 'report', eventIndex, eventId, stateVersion, []]));
}

async function addMonth(report) {
  const post = await addMonthRequest(report);
  const before = report.data.loads;
  const answer = await post();
  return { answer, before };
}

test('M1 bindings: the gateway checks a snapshotted framework adapter even with the same manifest', { timeout: 10_000 }, async (t) => {
  const report = await reportGateway(t, 11);
  const { data, views, exported } = report;
  const { answer, before } = await addMonth(report);
  assert.equal(answer.status, 200, answer.body);
  assert.deepEqual(data.kept.months, ['x0n1']);
  assert.equal(data.loads - before, 3, 'the version check, the in-transaction collection check and the gateway reload');
  assert.notEqual(views[0], exported[0]);
  assert.ok(Object.isFrozen(views[0]), 'the adapter the host serves is a frozen snapshot');
});

test('M1 bindings: the gateway applies the host collection bound to a factory adapter with a looser manifest', { timeout: 10_000 }, async (t) => {
  // Indexed traversal picks the stricter factory adapter. Only the first iterator supplies the looser one.
  const report = await reportGateway(t, 12, { adapterManifest: looserManifest, changingIterator: true });
  const post = await addMonthRequest(report);
  const before = report.data.loads;
  const answer = await post();

  await t.test('the host reads and calls the first iterator once', () => {
    assert.deepEqual(report.iteration, { reads: 1, calls: 1 });
  });
  await t.test('the gateway refuses after the adapter commits', () => {
    assert.equal(answer.status, 500, answer.body);
    assert.notEqual(report.views[0], report.exported[0]);
    assert.equal(report.data.loads - before, 3, 'the gateway reloads the collection after the adapter returns');
    assert.deepEqual(report.data.kept.months, ['x0n1']);
  });
  await t.test('raising only the host bound allows the same event', async () => {
    const allowed = await post(report.gatewayFor(looserManifest(report.manifest)));
    assert.deepEqual([answer.status, allowed.status], [500, 200], `${answer.body}\n${allowed.body}`);
  });
});

test('M1 bindings: the gateway checks a replayed insert against the host collection bound', { timeout: 10_000 }, async (t) => {
  const report = await reportGateway(t, 12);
  const looser = looserManifest(report.manifest);
  const original = await report.bind(looser, looser);
  const post = await addMonthRequest(original);
  const first = await post();
  assert.equal(first.status, 200, first.body);
  assert.deepEqual(report.data.kept.months, ['x0n1']);

  const before = report.data.loads;
  const refused = await post(report.gateway);
  assert.equal(refused.status, 500, refused.body);
  assert.equal(report.data.loads - before, 1, 'only the gateway reload runs on replay');
  assert.deepEqual(report.data.kept.months, ['x0n1']);

  process.env.MONTHS_APP_MONTHS = '11';
  const allowed = await post(report.gateway);
  assert.equal(allowed.status, 200, allowed.body);
  assert.equal(JSON.parse(allowed.body)[2]?.r, 1, 'the stored insert is answered once the collection fits');
  assert.deepEqual(report.data.kept.months, ['x0n1']);
});

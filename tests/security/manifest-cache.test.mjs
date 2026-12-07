import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request, Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildProject, formatText, writeBuild } from '@luxel-framework/compiler';
import { sessionSetCookie, startHost } from '@luxel-framework/gateway';
import { bundleRuntime } from '../../packages/runtime/build.mjs';
import { classicApp } from '../helpers/template-app.mjs';

const minimal = JSON.parse(readFileSync(new URL('../../specs/fixtures/valid/02-manifest-minimal.json', import.meta.url), 'utf8')).message;
const publicStatic = { public: true, static: true };
const privateNoCache = 'private, no-cache';
const cases = [
  ['public-static', 'public', publicStatic],
  ['internal-static', 'internal', publicStatic],
  ['confidential-static', 'confidential', publicStatic],
  ['restricted-static', 'restricted', publicStatic],
  ['signed-in', 'public', {}],
  ['visitor-session', 'public', { public: true }],
];

// Use Node's HTTP client and server over paired streams so the tests need no listener socket.
async function startInMemoryHost(t, configPath) {
  let server;
  const listen = t.mock.method(Server.prototype, 'listen', function (_port, callback) {
    server = this;
    callback();
    return this;
  });
  try {
    const host = await startHost(configPath, 0);
    t.after(() => host.close());
  } finally {
    listen.mock.restore();
  }
  return (path, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
    const endpoint = (send) => new Duplex({
      read() {},
      write(chunk, _encoding, done) { send(chunk); done(); },
      final(done) { send(null); done(); },
    });
    const client = endpoint((chunk) => peer.push(chunk));
    const peer = endpoint((chunk) => client.push(chunk));
    server.emit('connection', peer);
    const req = request({ path, method, headers: { Connection: 'close', ...headers }, createConnection: () => client }, async (res) => {
      try {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') });
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject).end();
  });
}

test('manifest responses are private and revalidated', async (t) => {
  const previousKeys = process.env.LUXEL_VIEW_KEYS;
  process.env.LUXEL_VIEW_KEYS = `manifest:${Buffer.alloc(32, 7).toString('base64')}`;
  t.after(() => {
    if (previousKeys === undefined) delete process.env.LUXEL_VIEW_KEYS;
    else process.env.LUXEL_VIEW_KEYS = previousKeys;
  });

  const dir = mkdtempSync(join(tmpdir(), 'luxel-manifest-cache-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const runtime = join(dir, 'runtime');
  mkdirSync(runtime);
  copyFileSync(new URL('../../packages/runtime/package.json', import.meta.url), join(runtime, 'package.json'));
  await bundleRuntime({ outDir: join(runtime, 'dist') });
  mkdirSync(join(dir, 'manifests'));
  mkdirSync(join(dir, 'pages'));
  writeFileSync(join(dir, 'pages', 'view.html'), '<!doctype html><html><head></head><body>View</body></html>');
  writeFileSync(join(dir, 'bindings.mjs'), `
    export function resolveSession() { throw new Error('A compiled manifest does not read the session'); }
    export const views = ${JSON.stringify(cases.map(([viewId, , route]) => ({ viewId, public: route.public })))}.map((view) => ({
      ...view, async load() { return { stateVersion: 0, zones: [] }; }, async handleEvent() { throw new Error('unexpected event'); },
    }));
  `);
  const config = { bindings: 'bindings.mjs', runtime, assets: {}, views: {}, variants: { dom: { renderer: 'dom' } }, home: '/dom/public-static' };
  const manifests = new Map();
  for (const [viewId, dataClass, route] of cases) {
    const manifest = { ...minimal, viewId, dataClass };
    manifests.set(viewId, manifest);
    config.views[viewId] = { manifest: `manifests/${viewId}.json`, page: 'pages/view.html', ...route };
    writeFileSync(join(dir, config.views[viewId].manifest), JSON.stringify(manifest));
  }
  const configPath = join(dir, 'luxel.config.json');
  writeFileSync(configPath, JSON.stringify(config));
  const send = await startInMemoryHost(t, configPath);

  for (const [viewId] of cases) {
    await t.test(viewId, async () => {
      const manifest = manifests.get(viewId);
      const hash = createHash('sha256').update(JSON.stringify(manifest)).digest('hex').slice(0, 12);
      const url = `/_luxel/m/${viewId}.${hash}.json`;
      const get = await send(url);
      assert.equal(get.status, 200, 'the compiled manifest is still served without a cookie');
      assert.deepEqual(JSON.parse(get.body), manifest);
      assert.equal(get.headers.vary, 'Accept-Encoding');
      assert.equal(get.headers['cache-control'], privateNoCache);

      const headers = { Cookie: 'example=session', 'Accept-Encoding': 'br' };
      const head = await send(`${url}?dataClass=public`, { method: 'HEAD', headers });
      assert.equal(head.status, 200);
      assert.equal(head.headers['content-encoding'], 'br');
      assert.equal(head.headers['cache-control'], privateNoCache);
      assert.equal(head.headers.vary, 'Accept-Encoding');
      const etag = head.headers.etag;
      assert.ok(etag);
      const revalidated = await send(url, { headers: { ...headers, 'If-None-Match': etag } });
      assert.equal(revalidated.status, 304);
      assert.equal(revalidated.headers['cache-control'], privateNoCache);
      assert.equal(revalidated.headers.vary, 'Accept-Encoding');
      assert.equal(revalidated.headers.etag, etag);
    });
  }

  const publicManifest = join(dir, config.views['public-static'].manifest);
  for (const [name, dataClass] of [['unknown', 'unclassified'], ['missing', undefined]]) {
    await t.test(`${name} dataClass refuses startup`, async (invalidTest) => {
      writeFileSync(publicManifest, JSON.stringify({ ...manifests.get('public-static'), dataClass }));
      await assert.rejects(startInMemoryHost(invalidTest, configPath), { code: 'LUXEL-S022' });
    });
  }

  await t.test('built application manifests', async (appTest) => {
    const app = classicApp({ build: false });
    appTest.after(app.remove);
    const sourceConfig = join(app.dir, 'luxel.config.ts');
    writeFileSync(sourceConfig, readFileSync(sourceConfig, 'utf8').replace('  variants: {', `
      runtime: ${JSON.stringify(runtime)},
      surfaces: { helper: { contract: 'login', title: 'Helper', loginView: 'login' } },
      pages: { board: { title: 'Board', contexts: ['login'], loginView: 'login', variants: ['dom'] } },
      variants: {
        client: { renderer: 'dom' },`));
    const bindings = join(app.dir, 'server', 'bindings.mjs');
    appendFileSync(bindings, `
      import { storeSessions } from '@luxel-framework/gateway';
      const sessions = storeSessions(sessionStore);
      export const sessionLookups = [];
      export function resolveSession(cookie, req) {
        sessionLookups.push(req.url);
        return sessions.resolveSession(cookie);
      }
      export const surfaces = { helper: async () => ({ surface: 'helper', contract: 'login', title: 'Helper',
        dataClass: 'public', components: Array.from({ length: 12 }, (_, index) => ({
          type: 'Text', id: 'intro-' + index, as: 'h1', text: 'Hello from the session-owned surface',
        })) }) };
      const stored = new Map();
      export const surfaceStore = {
        async put(entry, owner) { stored.set(entry.viewId, { entry, owner }); },
        async get(viewId, owner) { const kept = stored.get(viewId); return kept?.owner === owner ? kept.entry : null; },
      };
    `);
    const result = await buildProject({ root: app.dir });
    assert.ok(result.ok, formatText(result.diagnostics));
    writeBuild(result);
    const builtConfig = join(app.dir, 'luxel.config.json');
    const local = await startInMemoryHost(appTest, builtConfig);
    const remote = await startInMemoryHost(appTest, builtConfig);
    const { sessionStore, sessionLookups } = await import(pathToFileURL(bindings).href);
    const session = await sessionStore.rotate(null, { userId: 'manifest-user', roles: ['user'] });
    const headers = { Cookie: sessionSetCookie(session).split(';')[0] };

    const staticPage = await local('/dom/login');
    assert.equal(staticPage.status, 200);
    assert.equal(staticPage.headers['cache-control'], 'public, no-cache');
    assert.deepEqual(sessionLookups, []);
    const staticManifestUrl = /data-luxel-manifest="([^"]+)"/.exec(staticPage.body)?.[1];
    assert.ok(staticManifestUrl);
    await appTest.test('the session-free static page links to a private manifest with an ETag', async () => {
      const manifest = await local(staticManifestUrl);
      assert.equal(manifest.status, 200);
      const body = JSON.parse(manifest.body);
      assert.equal(body.dataClass, 'public');
      assert.equal(manifest.headers['cache-control'], privateNoCache);
      assert.equal(manifest.headers.vary, 'Accept-Encoding');
      const etag = manifest.headers.etag;
      assert.ok(etag);
      const revalidated = await local(staticManifestUrl, { headers: { 'If-None-Match': etag } });
      assert.equal(revalidated.status, 304);
      assert.equal(revalidated.headers['cache-control'], privateNoCache);
      assert.equal(revalidated.headers.etag, etag);
      assert.equal(revalidated.headers.vary, 'Accept-Encoding');
      assert.equal(revalidated.body, '');

      const runtimeUrl = /src="(\/_luxel\/r\/luxel-core\.[^"]+)"/.exec(staticPage.body)?.[1];
      const { template, map } = body.extensions['projection.slots@1'];
      for (const url of [runtimeUrl, template, map]) {
        assert.ok(url);
        const asset = await local(url);
        assert.equal(asset.status, 200, url);
        assert.equal(asset.headers['cache-control'], 'public, max-age=31536000, immutable', url);
      }
    });

    for (const path of ['/client/login', '/dom/board']) {
      await appTest.test(`the session-backed route ${path} links to the same private manifest`, async () => {
        const page = await local(path, { headers });
        assert.equal(page.status, 200);
        assert.equal(sessionLookups.at(-1), path);
        const url = /data-luxel-manifest="([^"]+)"/.exec(page.body)?.[1];
        assert.equal(url, staticManifestUrl);
        const manifest = await local(url, { headers });
        assert.equal(manifest.status, 200);
        assert.equal(manifest.headers['cache-control'], privateNoCache);
      });
    }

    const page = await local('/dom/helper', { headers });
    assert.equal(page.status, 200);
    const manifestUrl = /data-luxel-manifest="([^"]+)"/.exec(page.body)?.[1];
    assert.ok(manifestUrl);

    for (const [name, sendSurface] of [['projecting host', local], ['shared store', remote]]) {
      await appTest.test(`session-owned surface from the ${name}`, async () => {
        const manifest = await sendSurface(manifestUrl, { headers });
        assert.equal(manifest.status, 200);
        assert.equal(JSON.parse(manifest.body).dataClass, 'public');
        assert.equal(manifest.headers['cache-control'], privateNoCache);
        assert.equal(manifest.headers.vary, 'Cookie');
        const etag = manifest.headers.etag;
        assert.ok(etag);
        const revalidation = { 'If-None-Match': etag };
        const revalidated = await sendSurface(manifestUrl, { headers: { ...headers, ...revalidation } });
        assert.equal(revalidated.status, 304);
        assert.equal(revalidated.headers['cache-control'], privateNoCache);
        assert.equal(revalidated.headers.etag, etag);
        assert.equal(revalidated.headers.vary, 'Cookie');
        assert.equal(revalidated.body, '');
        const denied = await sendSurface(manifestUrl, { headers: revalidation });
        assert.equal(denied.status, 404);
        assert.equal(denied.headers.etag, undefined);
      });
    }

    await appTest.test('compressed surface manifests preserve their encoding and cookie Vary on 304', async () => {
      for (const encoding of ['br', 'gzip']) {
        const accept = { ...headers, 'Accept-Encoding': encoding };
        const head = await local(manifestUrl, { method: 'HEAD', headers: accept });
        assert.equal(head.status, 200);
        assert.equal(head.headers['content-encoding'], encoding);
        const etag = head.headers.etag;
        assert.ok(etag);
        assert.equal(head.headers['cache-control'], privateNoCache);
        const revalidated = await local(manifestUrl, { headers: { ...accept, 'If-None-Match': etag } });
        assert.equal(revalidated.status, 304);
        assert.equal(revalidated.headers['cache-control'], privateNoCache);
        assert.equal(revalidated.headers.etag, etag);
        assert.equal(head.headers.vary, 'Cookie, Accept-Encoding');
        assert.equal(revalidated.headers.vary, head.headers.vary);
      }
    });
  });
});

test('the production guide explains purging shared manifest caches on upgrade', () => {
  const guide = readFileSync(new URL('../../docs/guide/production.md', import.meta.url), 'utf8');
  const caching = guide.split('## Caching\n')[1]?.split('\n## ')[0]?.replace(/\s+/g, ' ') ?? '';
  assert.match(caching, /manifest entries .+ earlier release .+ survive the upgrade/i);
  assert.match(caching, /purge .+ shared caches/i);
});

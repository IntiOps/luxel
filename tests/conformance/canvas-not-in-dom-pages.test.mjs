import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildApp, readHostConfig, renderBootPage } from '../../packages/gateway/dist/src/index.js';
import { ROOT, templateApp } from '../helpers/template-app.mjs';

function assertNoCanvas(html, page) {
  // Catch both the import-map specifier and the module URL, including script and preload tags.
  assert.doesNotMatch(html, /\bluxel:canvas\b|\bluxel-canvas\.[0-9a-f]{12}\.js\b/i, `${page}: references the Canvas module`);
}

function checkDomPages(dir) {
  const { config } = readHostConfig(join(dir, 'luxel.config.json'));
  const app = buildApp({ ...config, runtime: join(ROOT, 'packages/runtime') }, dir);
  const pages = [];
  for (const [path, route] of app.routes.entries) {
    if (route.kind !== 'page' || config.variants[route.variant].renderer !== 'dom') continue;
    const { html } = renderBootPage(app, config, route.view, route.variant);
    assert.match(html, /data-luxel-renderer="dom"/, path);
    assertNoCanvas(html, path);
    pages.push(html);
  }
  assert.ok(pages.length > 0, `${dir}: no DOM pages were checked`);
  return { html: pages[0], canvasUrl: app.modules.get('canvas')?.url };
}

test('no DOM page from the lab build references the Canvas module', () => {
  checkDomPages(join(ROOT, 'examples', '03-luxel'));
});

test('no DOM page from the starter build references the Canvas module', (t) => {
  const starter = templateApp();
  t.after(starter.remove);
  checkDomPages(starter.dir);
});

test('a Canvas module added to a DOM page is detected', () => {
  const { html, canvasUrl } = checkDomPages(join(ROOT, 'examples', '03-luxel'));
  assert.ok(canvasUrl, 'the shipped runtime provides the Canvas module');

  const references = [
    `<script type="importmap">${JSON.stringify({ imports: { 'luxel:canvas': canvasUrl } })}</script>`,
    `<script type="module" src="${canvasUrl}"></script>`,
    `<link rel="modulepreload" href="${canvasUrl}">`,
  ];
  for (const reference of references) {
    const changed = html.replace('</head>', () => `${reference}</head>`);
    assert.throws(() => assertNoCanvas(changed, 'lab DOM page'), /references the Canvas module/);
  }
});

// ADR-078 (0.6.0): every document the host assembles carries one link to its own address after its contexts, and
// the two constant styles that say when it is seen. No script is added for it: the case it is for is the one in
// which no script of the framework runs.
//
// Here: every page of the lab (DOM, Visual accessible, Visual pure, the composite page, the surface) and of the
// starter, as the host renders them, without a browser. What a person sees is in tests/e2e (sprint6, phase0-apps,
// load-parts) and tests/a11y; the policy on a real host is in tests/security/load-parts-host.test.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildApp, pageShape, readHostConfig, renderBootPage, renderSurfacePage } from '../../packages/gateway/dist/src/host.js';
import { ROOT, templateApp } from '../helpers/template-app.mjs';

const sha256 = (text) => `sha256-${createHash('sha256').update(text).digest('base64')}`;
const PHASE_STYLE =
  '@keyframes luxel-phase{from,to{max-height:0;visibility:hidden}}[data-luxel-context]~[aria-live]{position:absolute}[data-luxel-context]~[aria-live]>a{display:none}' +
  '[data-luxel-context]:not([data-luxel-phase])~[aria-live]>a{display:block;overflow:hidden;animation:luxel-phase 8s!important}' +
  '[data-luxel-context][data-luxel-phase=failed]~[aria-live]{position:static}[data-luxel-context][data-luxel-phase=failed]~[aria-live]>a{display:block;animation:none!important}';
const NO_SCRIPT_STYLE = '[data-luxel-context]~[aria-live]{display:none}';
const TEXT = { es: 'Volver a cargar la página', en: 'Reload the page' };

function load(dir) {
  const { config } = readHostConfig(join(dir, 'luxel.config.json'));
  return { config, app: buildApp({ ...config, runtime: join(ROOT, 'packages/runtime') }, dir) };
}

/**
 * What one document must carry, whatever its renderer. `path`: the address the route table serves it at.
 * Returns the language the link's text was chosen for (the document's `<html lang>`: Spanish or anything else).
 */
function assertStartAgain(page, path, contexts) {
  const { html, styles, scripts } = page;
  const lang = /^es\b/i.test(/<html lang="([^"]*)"/.exec(html)?.[1] ?? '') ? 'es' : 'en';
  const link = `<div aria-live="polite"><a href="${path}">${TEXT[lang]}</a></div>`;
  assert.equal(html.split(link).length - 1, 1, `${path}: one link to the page's own address, in the page's language`);
  // After the last context, as its sibling: nothing of a view is after it, only the runtime.
  const after = html.slice(html.indexOf(link) + link.length);
  assert.doesNotMatch(after, /data-luxel-context|data-zone|<a\b|<style/, `${path}: the link is after every context`);
  assert.match(html.slice(0, html.indexOf(link)), /<\/div>$/, `${path}: the link follows the closing tag of the last context`);
  assert.equal((html.match(/<div data-luxel-context\b/g) ?? []).length, contexts, `${path}: ${contexts} context(s)`);
  // The two styles: constant, in the head, each allowed by its hash; the second only without JavaScript.
  const head = html.slice(0, html.indexOf('</head>'));
  assert.equal(head.split(`<style>${PHASE_STYLE}</style><noscript><style>${NO_SCRIPT_STYLE}</style></noscript>`).length - 1, 1, `${path}: the constant styles`);
  assert.ok(styles.includes(sha256(PHASE_STYLE)) && styles.includes(sha256(NO_SCRIPT_STYLE)), `${path}: both hashes are in style-src`);
  // No script for it: every script element is the import map, a data block, or a runtime module with its integrity.
  for (const [, attributes, inline] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (/\btype="(application\/json|importmap)"/.test(attributes)) continue;
    assert.equal(inline, '', `${path}: no inline code`);
    assert.match(attributes, /\btype="module" src="\/_luxel\/r\/luxel-[a-z]+\.[0-9a-f]{12}\.js" integrity="sha256-[A-Za-z0-9+/=]+"/, path);
  }
  assert.ok(scripts.every((hash) => /^sha256-/.test(hash)), path);
  return lang;
}

function checkPages(dir) {
  const { app, config } = load(dir);
  const seen = { dom: 0, visual: 0, composite: 0, es: 0, en: 0 };
  for (const [path, route] of app.routes.entries) {
    if (route.kind !== 'page') continue;
    const contexts = config.views[route.view].contexts?.length ?? 1;
    seen[assertStartAgain(renderBootPage(app, config, route.view, route.variant), path, contexts)] += 1;
    seen[config.variants[route.variant].renderer] += 1;
    if (contexts > 1) seen.composite += 1;
  }
  return { app, config, seen };
}

test('ADR-078: every page of the lab carries one link to its own address after its contexts, and the two constant styles', () => {
  const { seen } = checkPages(join(ROOT, 'examples', '03-luxel'));
  // The lab is in Spanish and has one view in English: both texts are met.
  assert.ok(seen.dom > 0 && seen.visual > 0 && seen.composite > 0 && seen.es > 0 && seen.en > 0, JSON.stringify(seen));
});

test('ADR-078: every page of the starter carries the same, in English', (t) => {
  const starter = templateApp();
  t.after(starter.remove);
  const { seen } = checkPages(starter.dir);
  assert.ok(seen.dom > 0 && seen.en === seen.dom && seen.es === 0, JSON.stringify(seen));
});

test('ADR-078: the page of a surface carries the link to its own address', () => {
  const { app, config } = load(join(ROOT, 'examples', '03-luxel'));
  const [surface] = Object.keys(config.surfaces ?? {});
  assert.ok(surface, 'the lab declares a surface');
  const contract = app.manifests.get(config.surfaces[surface].contract);
  for (const variant of Object.keys(config.variants)) {
    const page = renderSurfacePage(app, config, surface, variant, { id: `${surface}-probe`, url: contract.url, integrity: contract.integrity, manifest: contract.manifest });
    assert.equal(assertStartAgain(page, `/${variant}/${surface}`, 1), 'es');
  }
});

test('ADR-078: the same document for everyone: nothing of a session or a request is in the link or the styles', () => {
  const { app, config } = load(join(ROOT, 'examples', '03-luxel'));
  // A page the host fills per session differs from its unfilled form only inside its contexts.
  const outside = (html) => html.replace(/(<div data-luxel-context\b[^>]*>)[\s\S]*?(<\/div><div (?:data-luxel-context\b|aria-live="polite"><a href))/g, '$1$2');
  const unfilled = renderBootPage(app, config, 'secure-transfer', 'dom');
  const filled = renderBootPage(app, config, 'secure-transfer', 'dom', new Map([['secure-transfer', '<main>secret of a session</main>']]));
  assert.equal(outside(filled.html), outside(unfilled.html));
  assert.deepEqual(filled.styles, unfilled.styles);
  // A Visual shell is the same bytes on every call (it is served to everyone).
  assert.equal(renderBootPage(app, config, 'secure-transfer', 'visual').html, renderBootPage(app, config, 'secure-transfer', 'visual').html);
});

test('ADR-078, early send: the link is in the last piece of a page sent early; a document cut by the error tail does not carry it', () => {
  const { app, config } = load(join(ROOT, 'examples', '03-luxel'));
  const mounted = config.views.multi.contexts;
  const shape = pageShape(app, config, 'multi', 'dom', mounted);
  const link = `<div aria-live="polite"><a href="/dom/multi">${TEXT.es}</a></div>`;
  assert.equal(shape.pieces.length, mounted.length + 1);
  assert.ok(shape.pieces.at(-1).startsWith(`</div>${link}`), shape.pieces.at(-1).slice(0, 160));
  for (const piece of [shape.early, ...shape.pieces.slice(0, -1)]) assert.ok(!piece.includes('<a href'), 'no link before the last piece');
  // The error tail is the server's own error state: an alert, the closing tags, no link and no runtime.
  assert.match(shape.errorTail, /^<p role="alert"/);
  assert.ok(!shape.errorTail.includes('aria-live') && !shape.errorTail.includes('<a ') && !shape.errorTail.includes('<script'), shape.errorTail);
  // The style is in the head, which left with the early part: without the link it selects nothing.
  assert.ok(shape.early.includes(`<style>${PHASE_STYLE}</style>`));
});

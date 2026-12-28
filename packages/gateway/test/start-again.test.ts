// ADR-078 (0.6.0): the link every document carries for a start that fails, and the constant styles that say when
// it is seen. Unit level: the address rule, the markup, and the three texts whose hashes go in `style-src`.
// In a browser: tests/e2e/sprint6.spec.mjs, phase0-apps.spec.mjs and load-parts.spec.mjs; on a real host:
// tests/security/load-parts-host.test.mjs; every page of the lab: tests/conformance/start-again.test.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ROUTE_PATH, type RouteTable } from '@luxel-framework/check';
import { pageAddress } from '../src/host.js';
import { loadAgainText, noScriptStyle, PENDING_STYLE, PHASE_STYLE, startAgainMarkup } from '../src/projector.js';

const routes = (address: string | undefined) => ({ routes: { address: () => address } as unknown as RouteTable });

test('ADR-078 address: the page\'s own address is its declared path or its id address, a fixed path, and nothing else', () => {
  for (const path of ['/', '/dom/ledger', '/orders', '/a/b/c/d/e/f/g/h']) {
    assert.match(path, ROUTE_PATH);
    assert.equal(pageAddress(routes(path), 'ledger', 'dom'), path);
  }
  // A view or surface the table gives no address for is at its id address.
  assert.equal(pageAddress(routes(undefined), 'helper', 'dom'), '/dom/helper');
  for (const address of ['/orders/:id', '/orders/[id]', '/orders/{id}', '/orders/42%2F', '/orders?id=42', '/orders?whole', '//evil.example/', '/Orders', 'orders', '', 'https://evil.example/', '/a/b/c/d/e/f/g/h/i', '/orders#x', '/orders/', 'javascript:alert(1)'])
    assert.throws(() => pageAddress(routes(address), 'orders', 'dom'), /fixed address \(ADR-078\)/, address);
  // An id that is no path segment cannot make an address either.
  assert.throws(() => pageAddress(routes(undefined), '../x', 'dom'), /fixed address/);
});

test('ADR-078 markup: one polite live region with one link; the address and the text are escaped; no other attribute', () => {
  assert.equal(startAgainMarkup('/dom/ledger', 'Reload the page'), '<div aria-live="polite"><a href="/dom/ledger">Reload the page</a></div>');
  assert.equal(startAgainMarkup('/a"><script>', '<b>&"'), '<div aria-live="polite"><a href="/a&quot;&gt;&lt;script&gt;">&lt;b&gt;&amp;"</a></div>');
  // The text is the one of the link of a load in parts: the framework's, by the page's language.
  assert.equal(loadAgainText('es-PE'), 'Volver a cargar la página');
  assert.equal(loadAgainText('en'), 'Reload the page');
  assert.equal(loadAgainText(''), 'Reload the page');
});

test('ADR-078 style: one constant text keyed on data-luxel-phase; 8 s; both animation rules !important; nothing of an app in it', () => {
  assert.equal(
    PHASE_STYLE,
    '@keyframes luxel-phase{from,to{max-height:0;visibility:hidden}}' +
      '[data-luxel-context]~[aria-live]{position:absolute}' +
      '[data-luxel-context]~[aria-live]>a{display:none}' +
      '[data-luxel-context]:not([data-luxel-phase])~[aria-live]>a{display:block;overflow:hidden;animation:luxel-phase 8s!important}' +
      '[data-luxel-context][data-luxel-phase=failed]~[aria-live]{position:static}' +
      '[data-luxel-context][data-luxel-phase=failed]~[aria-live]>a{display:block;animation:none!important}',
  );
  // The same delay as the link of a load in parts (ADR-073 amendment 5, 4), and the same guard against a reset.
  assert.equal(PHASE_STYLE.match(/animation:luxel-phase (\d+)s!important/)?.[1], PENDING_STYLE.match(/animation:luxel-load (\d+)s!important/)?.[1]);
  assert.equal(PHASE_STYLE.match(/animation:[^;}]*/g)?.every((rule) => rule.endsWith('!important')), true);
  // A style element cannot be closed from inside, and no rule reaches outside the element after the contexts.
  for (const text of [PHASE_STYLE, noScriptStyle(false), noScriptStyle(true)]) assert.doesNotMatch(text, /<|url\(|@import|expression/);
  for (const rule of PHASE_STYLE.split('}').filter((rule) => rule && !rule.startsWith('@keyframes') && !rule.startsWith('from,to'))) assert.match(rule, /^\[data-luxel-context\][^{]*~\[aria-live\](?:>a)?\{/, rule);
});

test('ADR-078 without JavaScript: the link is not rendered; a document with pending values keeps the link of the load in parts', () => {
  assert.equal(noScriptStyle(false), '[data-luxel-context]~[aria-live]{display:none}');
  assert.equal(noScriptStyle(true), '[data-luxel-context]~[aria-live]{display:none}[data-luxel-context]:not([data-luxel-phase]) [data-zone=luxel-load-status]+div>a{max-height:none;visibility:visible}');
  // The rule it undoes is the last one of PENDING_STYLE, with the same selector (so the later one holds).
  const selector = '[data-luxel-context]:not([data-luxel-phase]) [data-zone=luxel-load-status]+div>a';
  assert.ok(PENDING_STYLE.endsWith(`${selector}{max-height:0;visibility:hidden}`));
  assert.ok(noScriptStyle(true).endsWith(`${selector}{max-height:none;visibility:visible}`));
});

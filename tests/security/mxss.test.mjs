// SEC-S7 mXSS (Sprint 7): for a corpus of hostile values, the tree a browser builds from the filled
// page has the same structure as the one it builds from the same page filled with benign values, in
// Chromium, Firefox and WebKit. Every slot kind is fed: texts, statuses, plain items, row texts, row
// input values, select options (zone and rows), enumerated attributes and numbers.
// "Structure": every element's tag and attribute NAMES, in order, <template> contents included.
// Values (text, attribute values) are not compared: they are where the payloads must land, as text.
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { compileProjection, fillProjection } from '@luxel-framework/gateway';
import { chromium, firefox, webkit } from '@playwright/test';

// The SEC-SLOTS values (tests/security/slots-projector.test.mjs), plus mutation-XSS classics:
// markup that parsers re-interpret (noscript, math/svg namespaces, nested templates, comments).
const HOSTILE = [
  '</script><script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  '"><svg onload=alert(1)>',
  "' onmouseover='alert(1)",
  'javascript:alert(1)',
  '&lt;b&gt;entity&amp;',
  '&#x3C;script&#x3E;',
  '<!-- comment -->',
  ']]><![CDATA[',
  'line\u2028separator\u2029paragraph',
  '{{luxel:runtime}}',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a template-injection payload, on purpose.
  '${constructor.constructor("alert(1)")()}',
  '\u202ebidi override',
  'emoji 🙂 ñ á ü',
  '</p></div></main><p>',
  'data-s="0"',
  "$' $` $& $$ replacement patterns",
  '<noscript><p title="</noscript><img src=x onerror=alert(1)>">',
  '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>',
  '<svg><style><img src=x onerror=alert(1)></style></svg>',
  '<template><script>alert(1)</script></template>',
  '</template><img src=x onerror=alert(1)>',
  '</textarea></title></option></select><img src=x onerror=alert(1)>',
  '<!--><img src=x onerror=alert(1)>-->',
  '<a href="javascript:alert(1)">x</a>',
  '\u0000<script>',
];

const APP = join(import.meta.dirname, '..', '..', 'examples', '03-luxel');
const config = JSON.parse(readFileSync(join(APP, 'luxel.config.json'), 'utf8'));
const asset = (name) => readFileSync(join(APP, config.assets[name]), 'utf8');
const projection = (view) => compileProjection(asset(`${view}.html`), JSON.parse(asset(`${view}.slots.json`)));
const TOKEN = 'v2.k1.aaaa.bbbb.cccccccccccccccccccccc';
const CSRF = 'C'.repeat(43);
const results = { engines: {}, values: HOSTILE.length };

/** The DynamicState and fill data of each view with `v` in every text, value and label. */
const STATES = {
  'device-panel': (v) => ({
    zones: { summary: { text: v }, selected: { text: v }, devices: { items: [{ key: 'd01', text: v }, { key: 'd02', text: v, disabled: true }] }, result: { status: 'error', text: v } },
  }),
  agencies: (v) => ({
    zones: {
      summary: { text: v },
      detail: { text: v },
      rows: { items: [0, 1].map((i) => ({ key: `ag-00${i}`, text: [v, v, v, v, v, v, v], enums: [i] })) },
      pages: { items: [{ key: 'p1', text: v }, { key: 'p2', text: v }] },
      result: { status: 'success', text: v },
    },
  }),
  guide: (v) => ({
    zones: {
      agency: { items: [{ key: 'ag-001', text: v }, { key: 'ag-003', text: v }], value: 'ag-003' },
      lines: { items: [{ key: 'l1', text: [v], values: ['p01', v] }, { key: 'l2', text: [v], values: [v, '3'] }] },
      total: { text: v },
      count: { text: v },
      result: { status: 'error', text: v },
    },
    fill: { lines: { options: [{ key: 'p01', text: v }, { key: 'p02', text: v }] } },
  }),
  cobranza: (v) => ({
    zones: {
      summary: { text: v },
      months: { number: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] },
      max: { number: 12 },
      total: { text: v },
      updated: { text: v },
      agencies: { items: [{ key: 'ag-001', text: [v, v], numbers: [10, 5] }] },
      periods: { items: [{ key: 'y2026', text: v }] },
    },
  }),
};

const fill = (view, value) => {
  const { zones, fill: extra } = STATES[view](value);
  const body = fillProjection(projection(view), { vsa: '0.7.0', type: 'DynamicState', viewId: view, stateVersion: 1, viewToken: TOKEN, zones }, CSRF, 'luxel-resume', extra);
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>t</title></head><body><div data-luxel-context>${body}</div></body></html>`;
};

/** In the page: the structure of the tree (tags, attribute names), template contents included. */
const structure = () => {
  const walk = (node) => {
    const out = [];
    for (const child of node.childNodes) {
      if (child.nodeType !== 1) continue;
      const names = [...child.attributes].map((a) => a.name).join(',');
      const inner = child.tagName === 'TEMPLATE' ? walk(child.content) : walk(child);
      out.push(`${child.tagName}[${names}]{${inner.join('')}}`);
    }
    return out;
  };
  return walk(document.body).join('');
};

let browsers = [];
before(async () => {
  browsers = await Promise.all([chromium, firefox, webkit].map(async (type) => ({ name: type.name(), browser: await type.launch() })));
});
after(async () => {
  await Promise.all(browsers.map((b) => b.browser.close()));
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(join(import.meta.dirname, '.results', 'mxss.json'), `${JSON.stringify(results, null, 2)}\n`);
});

test('SEC-S7 mXSS: hostile values never change the parsed tree, in Chromium, Firefox and WebKit', async () => {
  const views = Object.keys(STATES);
  for (const { name, browser } of browsers) {
    const page = await browser.newPage({ javaScriptEnabled: true });
    let compared = 0;
    for (const view of views) {
      await page.setContent(fill(view, 'benign value'));
      const benign = await page.evaluate(structure);
      // Control: the same page with one payload written raw (unescaped) does change the tree, so
      // the comparison would see a payload that became markup.
      await page.setContent(fill(view, 'benign value').replace('benign value', '<img src=x onerror=alert(1)>'));
      assert.notEqual(await page.evaluate(structure), benign, `${name} / ${view}: the control must differ`);
      for (const raw of HOSTILE) {
        await page.setContent(fill(view, raw));
        const hostile = await page.evaluate(structure);
        assert.equal(hostile, benign, `${name} / ${view}: ${JSON.stringify(raw)} changed the tree`);
        // Nothing executable appeared.
        assert.equal(await page.evaluate(() => document.querySelectorAll('script:not([type="application/json"]), iframe, object, embed, [onerror], [onload], [onmouseover], [onclick]').length), 0);
        compared += 1;
      }
    }
    await page.close();
    results.engines[name] = { version: browser.version(), views, comparisons: compared, differences: 0 };
  }
  assert.equal(Object.keys(results.engines).length, 3);
});

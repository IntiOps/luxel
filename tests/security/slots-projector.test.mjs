// SEC-SLOTS, projector level (no server, no browser): the real compiled templates and slot maps
// of examples/03-luxel (after `npm run build`), filled with hostile data in every slot kind.
//   - Structure: with a hostile value, the markup is exactly the markup a benign value gives;
//     the value only ever appears escaped, as text.
//   - Round trip: un-escaping the filled text gives back the hostile value byte for byte.
//   - Resume block: nothing in it can end the <script type="application/json"> element or start
//     a comment, and JSON.parse returns the same data.
//   - Attributes: only the closed list (disabled, data-key with a grammar-checked key, the status
//     class from the slot map); a hostile key is refused, never written.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { compileProjection, fillProjection } from '@luxel-framework/gateway';
import { validateDynamicState } from '@luxel-framework/protocol';

const APP = join(import.meta.dirname, '..', '..', 'examples', '03-luxel');
const config = JSON.parse(readFileSync(join(APP, 'luxel.config.json'), 'utf8'));
const asset = (name) => readFileSync(join(APP, config.assets[name]), 'utf8');
const projection = (viewId) => compileProjection(asset(`${viewId}.html`), JSON.parse(asset(`${viewId}.slots.json`)));

export const HOSTILE = [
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
  '‮bidi override',
  'emoji 🙂 ñ á ü',
  '</p></div></main><p>',
  'data-s="0"',
  "$' $` $& $$ replacement patterns",
];
// The protocol refuses markup and control characters in DynamicState text; the projector must be
// safe even for values the grammar would refuse (defence in depth), so it is fed both.
const BENIGN = 'benign value';

const unescapeHtml = (s) => s.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&');
const escapeHtml = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const TOKEN = 'v2.k1.aaaa.bbbb.cccccccccccccccccccccc';
const CSRF = 'C'.repeat(43);

function devicePanelState(text) {
  return {
    vsa: '0.5.0',
    type: 'DynamicState',
    viewId: 'device-panel',
    stateVersion: 7,
    viewToken: TOKEN,
    zones: {
      summary: { text },
      selected: { text },
      devices: { items: [{ key: 'd01', text }, { key: 'd02', text: 'ok', disabled: true }] },
      // 2026-12-08 P0.2 approach A: restart is the selected device's keyed action.
      restart: { items: [{ key: 'd01', text: 'Reiniciar dispositivo' }] },
      result: { status: 'error', text },
    },
  };
}

function resumeOf(html) {
  const match = /<script type="application\/json" id="luxel-resume">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(match, 'one resume block');
  return match[1];
}

test('SEC-SLOTS: hostile text in every text slot, status and item never changes the markup', () => {
  const p = projection('device-panel');
  // Sentinels around each value, so a payload that equals template text (e.g. 'data-s="0"') is
  // never confused with the template itself.
  const wrap = (v) => `ZQX${v}XQZ`;
  const benign = fillProjection(p, devicePanelState(wrap(BENIGN)), CSRF, 'luxel-resume');
  for (const raw of HOSTILE) {
    const value = wrap(raw);
    const html = fillProjection(p, devicePanelState(value), CSRF, 'luxel-resume');
    // Replace the escaped hostile value by the benign one: the result must be the benign page.
    assert.equal(html.split(escapeHtml(value)).join(wrap(BENIGN)), benign, `markup changed for ${JSON.stringify(raw)}`);
    const block = resumeOf(html);
    assert.doesNotMatch(block, /<\/|<!--|[<>&\u2028\u2029]/, `resume block for ${JSON.stringify(value)}`);
    assert.equal(JSON.parse(block).v, 7);
    // No text of a slot is repeated in the block (H-NO-DUP at the projector).
    assert.ok(!JSON.stringify(JSON.parse(block)).includes(JSON.stringify(value).slice(1, -1)), 'slot text duplicated in the block');
  }
});

test('SEC-SLOTS: un-escaping the filled text gives the value back byte for byte', () => {
  const p = projection('device-panel');
  for (const value of HOSTILE) {
    const html = fillProjection(p, devicePanelState(value), CSRF, 'luxel-resume');
    const summary = /data-zone="summary" data-s="\d+">([^<]*)</.exec(html)?.[1];
    assert.equal(unescapeHtml(summary ?? ''), value);
    const item = /data-key="d01">([^<]*)</.exec(html)?.[1];
    assert.equal(unescapeHtml(item ?? ''), value);
  }
});

test('SEC-SLOTS: attributes come only from the closed list; hostile keys are refused', () => {
  const p = projection('device-panel');
  const html = fillProjection(p, devicePanelState(BENIGN), CSRF, 'luxel-resume');
  assert.match(html, /data-key="d02" disabled>ok</, 'boolean attribute from state');
  assert.match(html, /<p class="notice notice--error" role="alert">benign value<\/p>/, 'status class from the slot map');
  for (const key of ['d01" onclick="x', 'D01', '../x', 'a b', '<k>', '']) {
    const state = devicePanelState(BENIGN);
    state.zones.devices.items = [{ key, text: 'x' }];
    assert.equal(validateDynamicState(state).ok, false, `the protocol already refuses key ${JSON.stringify(key)}`);
    assert.throws(() => fillProjection(p, state, CSRF, 'luxel-resume'), /invalid item key/, `key ${JSON.stringify(key)}`);
  }
  // A truthy non-boolean never becomes an attribute (only `=== true`).
  const truthy = devicePanelState(BENIGN);
  truthy.zones.restart.items[0].disabled = 'disabled" onfocus="x';
  assert.doesNotMatch(fillProjection(p, truthy, CSRF, 'luxel-resume'), /onfocus/);
});

test('SEC-SLOTS: more items than the declared limit are refused', () => {
  const p = projection('device-panel');
  const state = devicePanelState(BENIGN);
  state.zones.devices.items = Array.from({ length: 31 }, (_, i) => ({ key: `d${i}`, text: 'x' }));
  assert.throws(() => fillProjection(p, state, CSRF, 'luxel-resume'), /31 items, the slot map allows 30/);
});

test('SEC-SLOTS: a template with script, handlers or foreign markers is refused at start-up', () => {
  const map = JSON.parse(asset('device-panel.slots.json'));
  const template = asset('device-panel.html');
  for (const bad of [template.replace('<h1', '<script>x</script><h1'), template.replace('<h1', '<h1 onclick="x"'), template.replace('data-s="0"', 'data-s="0" data-s="0"'), template.replace(' data-s="4"', '')]) {
    assert.throws(() => compileProjection(bad, map));
  }
});

test('SEC-SLOTS: the money and input slots of the transfer view escape too', () => {
  const p = projection('secure-transfer');
  for (const value of HOSTILE) {
    const state = {
      vsa: '0.5.0',
      type: 'DynamicState',
      viewId: 'secure-transfer',
      stateVersion: 1,
      viewToken: TOKEN,
      zones: { balance: { text: value, amountCents: 1 }, authorize: { disabled: true, status: 'idle' }, result: { status: 'success', text: value } },
    };
    const html = fillProjection(p, state, CSRF, 'luxel-resume');
    assert.doesNotMatch(html.split(escapeHtml(value)).join(''), /<img|<svg|onerror|onload|<script>alert/, JSON.stringify(value));
    assert.match(html, /data-zone="authorize" data-s="\d+" aria-busy="false" disabled>/);
    assert.deepEqual(JSON.parse(resumeOf(html)).z, { balance: { amountCents: 1 }, authorize: { status: 'idle' } });
  }
});

test('SEC-SLOTS: the boot page inserts filled views in one pass (no placeholder or $-pattern injection)', async () => {
  const { buildApp, readHostConfig, renderBootPage } = await import('@luxel-framework/gateway');
  const { config, dir } = readHostConfig(join(APP, 'luxel.config.json'));
  const app = buildApp(config, dir);
  const p = app.projections.get('device-panel').projection;
  for (const raw of ['{{luxel:runtime}}', '{{luxel:styles}}{{luxel:context}}', "$' $` $& $$"]) {
    const filled = new Map([['device-panel', fillProjection(p, devicePanelState(raw), CSRF, 'luxel-resume')]]);
    const { html } = renderBootPage(app, config, 'device-panel', 'dom', filled);
    // Sprint 6: the page's modules (core and collection, decision 15) and its inline CSS (ADR-015).
    assert.equal(html.match(/<script type="module" src=/g)?.length, 2, `the runtime modules inserted once for ${JSON.stringify(raw)}`);
    // 0.6.0 (ADR-078): besides the page CSS, every document has the two constant styles of the link for a start
    // that fails. Each of the three is inserted once.
    assert.equal(html.match(/<style>/g)?.length, 3, 'the page CSS and the two constant styles inserted once');
    assert.equal(html.split('<style>@keyframes luxel-phase').length - 1, 1, 'the style of the link inserted once');
    assert.equal(html.split('<noscript><style>').length - 1, 1, 'the style for no JavaScript inserted once');
    assert.ok(html.includes(`data-zone="summary" data-s="0">${escapeHtml(raw)}</p>`), `the value is kept as text: ${JSON.stringify(raw)}`);
    assert.equal(html.match(/<!doctype html>/g)?.length, 1, 'no duplicated document');
  }
});

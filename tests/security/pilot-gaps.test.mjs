// Sprint 11 (Step 9, the internal pilot's adoption report): an input's current value is written at first
// paint, escaped as an attribute, never for a password input, and not repeated in the resume block.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildApp, readHostConfig } from '@luxel-framework/gateway';
import { fillProjection } from '../../packages/gateway/dist/src/projector.js';
import { templateApp } from '../helpers/template-app.mjs';

test('an input shows its value at first paint, escaped; a password never; no duplicate in the resume block', () => {
  const app = templateApp();
  try {
    const { config, dir } = readHostConfig(join(app.dir, 'luxel.config.json'));
    const built = buildApp(config, dir);
    const contacts = built.projections.get('contacts');
    const slots = contacts.projection.map.slots.filter((s) => s.kind === 'attr');
    assert.ok(slots.find((s) => s.zone === 'name')?.value === true, 'the name input carries its value');
    const state = { vsa: '0.9.0', type: 'DynamicState', viewId: 'contacts', stateVersion: 1, viewToken: 'v2.k1.tpa0dx.tpa12x.iuyy70P3ASdyCzEPKTjLYQ', zones: { name: { value: 'Ana "&" >x' }, email: { value: '' } } };
    const html = fillProjection(contacts.projection, state, 'csrf', 'luxel-resume');
    assert.match(html, /name="name"[^>]* value="Ana &quot;&amp;&quot; &gt;x"/);
    assert.doesNotMatch(html, /name="email"[^>]* value=/, 'an empty value writes nothing');
    const resume = /id="luxel-resume">([^<]*)</.exec(html)[1];
    assert.ok(!resume.includes('Ana'), 'the value is not repeated in the resume block');
    const login = built.projections.get('login');
    const password = login.projection.map.slots.find((s) => s.zone === 'password');
    assert.equal(password.value, undefined, 'a password input has no value slot');
    const loginHtml = fillProjection(login.projection, { ...state, viewId: 'login', zones: { password: { value: 'secret-value' }, username: { value: 'demo' } } }, '', 'luxel-resume');
    assert.ok(!/value="secret-value"/.test(loginHtml), 'never a password in the page');
    assert.match(loginHtml, /name="username"[^>]* value="demo"/);
  } finally {
    app.remove();
  }
});

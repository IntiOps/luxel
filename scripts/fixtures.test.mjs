// Runs every language-independent fixture in specs/fixtures against @luxel-framework/protocol.
//   valid/, invalid/                 the core documents (VSA-0001: manifests, states): accepted /
//                                    rejected by validateMessage; every DynamicState fixture is
//                                    also run through the runtime's compact checker
//                                    (checkDynamicState, ADR-016), which must give the same verdict;
//   wire/requests|answers/valid|invalid  the 0.6 compact wire (VSA-0001 §9), decoded against
//                                    wire/context.json (requests by the gateway, answers by the
//                                    runtime); an invalid one is refused for its stated reason;
//   slot-maps/valid|invalid          slot maps (VSA-0004, 0.5) with the manifest they belong to: the
//                                    grammar plus the structural markup check (@luxel-framework/check);
//   extensions/<key>/valid|invalid   a capability extension (VSA-0002, VSA-0003…): a whole
//                                    manifest; valid ones pass the core AND the extension's
//                                    grammar; invalid ones are rejected by the extension's
//                                    grammar on its own (the core may reject them too).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkDynamicState, checkEventAnswer, decodeEventRequest, readRequestHead, validateDynamicState, validateExtensions, validateMessage, validateStaticManifest } from '@luxel-framework/protocol';
import { KNOWN_EXTENSIONS, validateSlotMap } from '@luxel-framework/protocol/ext';
import { checkSlotMapMarkup } from '@luxel-framework/check/markup';

const root = join(import.meta.dirname, '..', 'specs', 'fixtures');
const read = (dir) =>
  readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((file) => ({ file, ...JSON.parse(readFileSync(join(dir, file), 'utf8')) }));

for (const expectation of ['valid', 'invalid']) {
  const fixtures = read(join(root, expectation));
  test(`core ${expectation} fixtures (${fixtures.length})`, () => {
    assert.ok(fixtures.length >= (expectation === 'valid' ? 15 : 25), 'enough fixtures');
    for (const { file, description, message } of fixtures) {
      const result = validateMessage(message);
      assert.equal(result.ok, expectation === 'valid', `${file}: ${description}${result.ok ? '' : ` → ${JSON.stringify(result.errors)}`}`);
      if (message?.type === 'DynamicState') {
        // The runtime's compact checker must agree with the reference validator.
        assert.equal(checkDynamicState(message).ok, validateDynamicState(message).ok, `${file}: checkDynamicState disagrees with validateDynamicState`);
      }
    }
  });
}

/* ── the 0.6 wire ─────────────────────────────────────────────────── */

const context = JSON.parse(readFileSync(join(root, 'wire', 'context.json'), 'utf8')).manifest;
test('wire context manifest is a valid 0.6 manifest', () => assert.ok(validateStaticManifest(context).ok));
const wireView = (addressing) => ({
  viewId: context.viewId,
  zones: new Set(context.zones.map((z) => z.zoneId)),
  texts: context.texts,
  ...(addressing === 'path' ? {} : { addresses: context.addresses }),
});
const expectReason = (file, result, expect) => {
  if (!expect) return;
  assert.ok(result.errors.some((e) => `${e.path} ${e.message}`.includes(expect)), `${file}: expected an error about "${expect}", got ${JSON.stringify(result.errors)}`);
};
for (const expectation of ['valid', 'invalid']) {
  const requests = read(join(root, 'wire', 'requests', expectation));
  test(`wire request ${expectation} fixtures (${requests.length})`, () => {
    assert.ok(requests.length >= (expectation === 'valid' ? 3 : 20), 'enough fixtures');
    for (const { file, description, message, expect, viewToken } of requests) {
      const head = readRequestHead(message);
      // VSA 0.8 (Sprint 9): the view token is a header (0.8.1: Avt), given beside the body.
      const result = head.ok ? decodeEventRequest(head.value, context, viewToken) : head;
      assert.equal(result.ok, expectation === 'valid', `${file}: ${description}${result.ok ? '' : ` → ${JSON.stringify(result.errors)}`}`);
      if (!result.ok) expectReason(file, result, expect);
    }
  });
  const answers = read(join(root, 'wire', 'answers', expectation));
  test(`wire answer ${expectation} fixtures (${answers.length})`, () => {
    assert.ok(answers.length >= (expectation === 'valid' ? 10 : 20), 'enough fixtures');
    for (const { file, description, message, expect, addressing } of answers) {
      // The strict check (Sprint 7): the browser's decoder plus the reference error grammar.
      const result = checkEventAnswer(wireView(addressing), message, '01JH8Z3Q9V6X2K4M7N5P');
      assert.equal(result.ok, expectation === 'valid', `${file}: ${description}${result.ok ? '' : ` → ${JSON.stringify(result.errors)}`}`);
      if (!result.ok) expectReason(file, result, expect);
    }
  });
}

for (const key of readdirSync(join(root, 'extensions')).sort()) {
  const grammar = KNOWN_EXTENSIONS.find((g) => g.key === key);
  test(`extension ${key} fixtures`, () => {
    assert.ok(grammar, `no grammar for ${key}`);
    for (const { file, description, message } of read(join(root, 'extensions', key, 'valid'))) {
      const core = validateStaticManifest(message);
      assert.ok(core.ok, `${key}/valid/${file}: core rejects it → ${JSON.stringify(core.ok ? [] : core.errors)}`);
      const full = validateExtensions(core.value, KNOWN_EXTENSIONS);
      assert.ok(full.ok, `${key}/valid/${file}: ${description} → ${JSON.stringify(full.ok ? [] : full.errors)}`);
    }
    const invalid = read(join(root, 'extensions', key, 'invalid'));
    assert.ok(invalid.length >= 3, 'enough invalid fixtures');
    for (const { file, description, message } of invalid) {
      const alone = grammar.validate(message.extensions?.[key], message);
      assert.equal(alone.ok, false, `${key}/invalid/${file}: ${description} — accepted by the extension grammar`);
    }
  });
}

for (const expectation of ['valid', 'invalid']) {
  const fixtures = read(join(root, 'slot-maps', expectation));
  test(`slot map ${expectation} fixtures (${fixtures.length})`, () => {
    assert.ok(fixtures.length >= 3, 'enough fixtures');
    for (const { file, description, message, manifest, expect } of fixtures) {
      const core = validateStaticManifest(manifest);
      assert.ok(core.ok, `${file}: its manifest must be core-valid`);
      // Sprint 12 (ADR-054): the grammar (@luxel-framework/protocol) plus the structural check of the static
      // markup (@luxel-framework/check, an HTML5 parser), as luxel build, luxel check and luxel-host run them.
      const grammar = validateSlotMap(message, core.value);
      const markup = grammar.ok ? checkSlotMapMarkup(grammar.value) : [];
      const result = grammar.ok && markup.length === 0 ? grammar : { ok: false, errors: grammar.ok ? markup : grammar.errors };
      assert.equal(result.ok, expectation === 'valid', `${file}: ${description}${result.ok ? '' : ` → ${JSON.stringify(result.errors)}`}`);
      // An invalid fixture is refused for the reason it was written for, not for another one.
      if (!result.ok) assert.ok(result.errors.some((e) => `${e.path} ${e.message}`.includes(expect)), `${file}: expected an error about "${expect}", got ${JSON.stringify(result.errors)}`);
    }
  });
}

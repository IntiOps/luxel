#!/usr/bin/env node
// Wire-format alternatives for one Scenario A update (Sprint 6, Step 3; ADR-016). Takes the request
// and answer of one valid transfer as recorded in two HARs (Sprint 5 model and Sprint 6 model, from
// phase0.mjs's delta runs) and re-encodes the Sprint 6 one in the alternatives the ADR weighs. Body
// bytes are exact (UTF-8 of the JSON); the HTTP headers are the ones recorded in the HARs, the same
// for every alternative of a model. Bodies under 1 KiB travel uncompressed (the dynamic
// compression rule of every implementation, ADR-005), so raw bytes are the wire bytes; Brotli is
// shown for reference only.
//
//   node bench/wire-alternatives.mjs --s5 <Sprint 5 delta HAR> --s6 <Sprint 6 delta HAR> [--out <file>]
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { brotliCompressSync, constants } from 'node:zlib';

const EXAMPLES = join(import.meta.dirname, '..');
const { values } = parseArgs({ options: { s5: { type: 'string' }, s6: { type: 'string' }, out: { type: 'string' } } });
if (!values.s5 || !values.s6) throw new Error('--s5 and --s6 HAR paths are required');

function sample(path) {
  const har = JSON.parse(readFileSync(path, 'utf8'));
  const entry = har.log.entries.find((e) => e.request.method === 'POST' && /\/_luxel\/event$/.test(new URL(e.request.url).pathname));
  const c = entry.response.content;
  return {
    request: entry.request.postData.text,
    answer: c.encoding === 'base64' ? Buffer.from(c.text, 'base64').toString('utf8') : c.text,
    requestHeaders: entry.request.headersSize,
    responseHeaders: entry.response.headersSize,
  };
}

const s5 = sample(values.s5);
const s6 = sample(values.s6);
const manifest = JSON.parse(readFileSync(join(EXAMPLES, '03-luxel', 'manifests', 'secure-transfer.json'), 'utf8'));
const event = manifest.events[0];
const [vsa, viewId, eventIndex, eventId, stateVersion, viewToken, inputs] = JSON.parse(s6.request);
const [version, ops] = JSON.parse(s6.answer);
const compose = (value) => (Array.isArray(value) ? manifest.texts[value[0]].replace(/\{(\d)\}/g, (_, i) => value[Number(i) + 1]) : value);
const byName = (op) => [manifest.addresses[op[0]], ...op.slice(1)];
const fullText = (op) => (op[1] ? [op[0], { ...op[1], ...(op[1].t !== undefined ? { t: compose(op[1].t) } : {}) }] : op);

const alternatives = [
  { id: 'S5', label: 'VSA 0.5 (Sprint 5): JSON objects, names, full texts, delta envelope', request: s5.request, answer: s5.answer, headers: s5 },
  { id: 'S6', label: 'VSA 0.6 (chosen): arrays, event and fields by index, slots by index, message templates', request: s6.request, answer: s6.answer, headers: s6 },
  {
    id: 'A1',
    label: '0.6 with names: event name and named inputs; zones by id',
    request: JSON.stringify([vsa, viewId, event.event, eventId, stateVersion, viewToken, Object.fromEntries(event.fields.map((f, i) => [f.name, inputs[i]]))]),
    answer: JSON.stringify([version, ops.map(byName)]),
    headers: s6,
  },
  { id: 'A2', label: '0.6 without message templates (full composed texts)', request: s6.request, answer: JSON.stringify([version, ops.map(fullText)]), headers: s6 },
  { id: 'A3', label: '0.6 with zones by id (indices only in the request)', request: s6.request, answer: JSON.stringify([version, ops.map(byName)]), headers: s6 },
  {
    id: 'A4',
    label: '0.6 without the viewId in the request (taken from the token): not chosen: the v2 token (unchanged by the brief) does not carry the view in clear, and the gateway needs the view to pick the manifest before it verifies the token',
    request: JSON.stringify([vsa, eventIndex, eventId, stateVersion, viewToken, inputs]),
    answer: s6.answer,
    headers: s6,
  },
];

const br = (s) => brotliCompressSync(Buffer.from(s), { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }).length;
const rows = alternatives.map((a) => {
  const requestBody = Buffer.byteLength(a.request);
  const answerBody = Buffer.byteLength(a.answer);
  return {
    id: a.id,
    label: a.label,
    requestBody,
    answerBody,
    bodies: requestBody + answerBody,
    perUpdateWire: a.headers.requestHeaders + requestBody + a.headers.responseHeaders + answerBody,
    headers: { request: a.headers.requestHeaders, response: a.headers.responseHeaders },
    brotliReference: { request: br(a.request), answer: br(a.answer) },
    request: a.request,
    answer: a.answer,
  };
});
for (const r of rows) console.log(`${r.id.padEnd(3)} request ${String(r.requestBody).padStart(4)} B  answer ${String(r.answerBody).padStart(4)} B  bodies ${String(r.bodies).padStart(4)} B  per update (with headers) ${r.perUpdateWire} B  — ${r.label}`);
const out = { method: 'Exact UTF-8 bytes of one Scenario A valid transfer, re-encoded; headers from the HARs (local, Chromium).', sources: { s5: values.s5, s6: values.s6 }, rows };
if (values.out) writeFileSync(values.out, `${JSON.stringify(out, null, 2)}\n`);

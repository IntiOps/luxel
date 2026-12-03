#!/usr/bin/env node
// Sprint 11 (SEC-FUZZ-DIFF): differential fuzzing of the three implementations of VSA 0.9.
//
//   node tests/fuzz/diff.mjs [--inputs 10000000] [--workers N] [--seed S] [--out <file.json>]
//
//   reference  tests/fuzz/reference.mjs: written from the spec, imports nothing of the framework
//   gateway    @luxel-framework/protocol as the gateway runs it: parseJson, readRequestHead +
//              decodeEventRequest, checkEventAnswer, validateDynamicState
//   runtime    the same sources bundled exactly as the shipped runtime modules are (esbuild,
//              minified, globalThis.__LUXEL_TERSE__ = true): parseJson, decodeEventAnswer,
//              checkDynamicState, encodeEventRequest
//
// Every input is a JSON text: generated from the grammar, taken from the conformance fixtures, or
// a fixture/generated text mutated (structure and bytes). For each one the implementations must
// agree on accept/refuse and on the decoded result:
//   - requests: reference vs gateway, and a round trip through the runtime's encoder;
//   - answers: reference (gateway role) vs gateway, reference (runtime role) vs runtime;
//   - dynamic states: reference vs gateway vs runtime.
// Discrepancies are written (input, verdicts, outputs) to the output file; the process exits 1 when
// there is any.
import { availableParallelism } from 'node:os';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { build } from 'esbuild';
import * as reference from './reference.mjs';

const HERE = import.meta.dirname;
const ROOT = join(HERE, '..', '..');
const FIXTURES = join(ROOT, 'specs', 'fixtures');

/* ── the runtime's decoders, bundled as the runtime build does ── */
async function runtimeBundle() {
  const dir = join(HERE, '.build');
  mkdirSync(dir, { recursive: true });
  const entry = join(dir, 'runtime-entry.mjs');
  writeFileSync(entry, `export { parseJson, decodeEventAnswer, checkDynamicState, encodeEventRequest } from ${JSON.stringify(join(ROOT, 'packages', 'protocol', 'src', 'index.ts'))};\n`);
  const out = join(dir, 'runtime-protocol.mjs');
  await build({ entryPoints: [entry], bundle: true, minify: true, format: 'esm', platform: 'browser', target: 'es2022', outfile: out, define: { 'globalThis.__LUXEL_TERSE__': 'true' }, logLevel: 'silent' });
  return out;
}

/* ── seeded randomness ── */
function rng(seed) {
  let s = seed >>> 0 || 1;
  const next = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
  return { next, int: (n) => Math.floor(next() * n), pick: (a) => a[Math.floor(next() * a.length)], chance: (p) => next() < p };
}

const read = (dir) => readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));

/* ── the generator ── */
const TRICKY_STRINGS = ['', 'a', 'Ana', '5 < 10', '<b>', '<', '</', '<!--', '<?x', 'a\u0000b', 'tab\tok', 'nl\nok', '‮', ' ', '\u0085', '\u007f', 'é', '😀', '{0}', '{1}', '{10}', 'x'.repeat(512), 'x'.repeat(513), 'x'.repeat(2048), 'x'.repeat(2049), '__proto__', 'constructor', 'javascript:alert(1)', 'd07', 'D07', 'd-7', '-d7', 'a'.repeat(32), 'a'.repeat(33)];
const TRICKY_NUMBERS = [0, 1, -1, 2, 7, 8, 255, 256, 1.5, -0, 2 ** 53 - 1, 2 ** 53, -(2 ** 53), 3_600_000, 3_600_001, 1e21];

function generator(r, ctx) {
  const str = () => (r.chance(0.6) ? r.pick(TRICKY_STRINGS) : Array.from({ length: r.int(12) }, () => String.fromCharCode(r.chance(0.9) ? 32 + r.int(95) : r.int(0x3000))).join(''));
  const num = () => (r.chance(0.7) ? r.pick(TRICKY_NUMBERS) : r.int(1000));
  const anyValue = (depth = 0) => {
    const k = r.int(depth > 2 ? 4 : 7);
    return [() => str(), () => num(), () => r.chance(0.5), () => null, () => Array.from({ length: r.int(4) }, () => anyValue(depth + 1)), () => Object.fromEntries(Array.from({ length: r.int(3) }, () => [r.pick(['t', 'd', 's', 'v', 'a', 'o', 'n', 'l', 'k', 'e', 'm', 'r', 'w', 'x', str()]), anyValue(depth + 1)])), () => [r.int(4), str()]][k]();
  };
  const textValue = () => (r.chance(0.7) ? str() : [r.chance(0.9) ? r.int(ctx.texts.length + 1) : r.pick(TRICKY_NUMBERS), ...Array.from({ length: r.chance(0.1) ? 9 + r.int(4) : r.int(4) }, () => (r.chance(0.9) ? r.pick(['a', 'b', '1']) : num()))]);
  const itemState = (withKey) => {
    const o = {};
    if (withKey) o.k = r.chance(0.9) ? r.pick(['d01', 'd02', 'd07', 'a', 'x-1']) : str();
    const keys = ['t', 'd', 'v', 'n', 'e', 'k'];
    for (let i = r.int(3) + (withKey ? 0 : 1); i > 0; i -= 1) {
      const key = r.pick(keys);
      o[key] = key === 't' ? (r.chance(0.3) ? Array.from({ length: r.int(4) }, textValue) : textValue()) : key === 'd' ? r.chance(0.5) : key === 'v' ? Array.from({ length: r.int(4) }, str) : key === 'n' ? Array.from({ length: r.int(4) }, num) : key === 'e' ? Array.from({ length: r.int(4) }, () => r.int(10)) : r.chance(0.5) ? 'd01' : str();
    }
    return o;
  };
  const zoneState = () => {
    const o = {};
    for (let i = r.int(3) + 1; i > 0; i -= 1) {
      const key = r.pick(['t', 'd', 's', 'v', 'a', 'o', 'n', 'l']);
      o[key] = key === 't' ? textValue() : key === 'd' ? r.chance(0.5) : key === 's' ? r.pick(['i', 'p', 'e', 's', 'x']) : key === 'v' || key === 'o' ? str() : key === 'a' ? num() : key === 'n' ? (r.chance(0.5) ? num() : Array.from({ length: r.int(4) }, num)) : Array.from({ length: r.int(4) }, () => itemState(true));
    }
    return o;
  };
  const addr = () => (r.chance(0.85) ? r.int(ctx.addresses.length + 1) : r.chance(0.5) ? r.pick(ctx.addresses) : str());
  const op = () => {
    const kind = r.int(6);
    const a = addr();
    const key = r.chance(0.9) ? r.pick(['d01', 'd02', 'd07']) : str();
    return [[a], [a, zoneState()], [a, key, itemState(false)], [a, key, 0], [a, key, itemState(false), r.pick(['', 'd01', 'd02'])], [a, key, 0, r.pick(['', 'd01', str()])]][kind];
  };
  const answer = () => {
    if (r.chance(0.25)) {
      const e = { e: r.pick(['VALIDATION', 'STATE_CONFLICT', 'RATE_LIMITED', 'TOKEN_EXPIRED', 'INCOMPATIBLE', 'NOT_A_CODE', 'bad', '']), m: textValue(), r: r.pick(['none', 'retry', 'refresh', 'full-sync', 'x']) };
      if (r.chance(0.3)) e.v = num();
      if (r.chance(0.3)) e.w = num();
      if (r.chance(0.05)) e[r.pick(['x', 'code', 'vsa'])] = 1;
      return e;
    }
    const value = [num(), Array.from({ length: r.int(5) }, op)];
    if (r.chance(0.3)) value.push(Object.fromEntries([[r.pick(['t', 'n', 'r', 'x']), r.pick([1, 'v2.k1.aaaaaaaaaaaaaaaa', 'secure-transfer', str()])]]));
    return value;
  };
  const request = () => {
    const index = r.chance(0.9) ? r.int(ctx.manifest.events.length) : r.pick([-1, 9, 1.5, '0']);
    const decl = ctx.manifest.events[index];
    const body = [r.chance(0.95) ? '0.9.0' : str(), r.chance(0.95) ? ctx.manifest.viewId : str(), index];
    const withId = decl ? !decl.read !== r.chance(0.08) : r.chance(0.5);
    if (withId) body.push(r.chance(0.9) ? 'UYxlmyqh64e3Hycwz5NSjA' : str());
    body.push(r.chance(0.9) ? r.int(20) : num());
    body.push(decl && r.chance(0.9) ? decl.fields.map(() => str()) : Array.from({ length: r.int(3) }, str));
    if ((decl?.param && r.chance(0.92)) || r.chance(0.05)) body.push(r.chance(0.9) ? r.pick(['d01', 'd07']) : str());
    return body;
  };
  const state = () => {
    const zones = {};
    for (let i = r.int(4); i > 0; i -= 1) {
      const id = r.chance(0.9) ? r.pick(ctx.addresses) : str();
      const z = {};
      for (let j = r.int(3) + 1; j > 0; j -= 1) {
        const key = r.pick(['text', 'value', 'overlay', 'disabled', 'status', 'amountCents', 'number', 'items', 'x']);
        z[key] = key === 'items' ? Array.from({ length: r.int(3) }, () => ({ key: r.pick(['a', 'b', 'd01']), ...(r.chance(0.8) ? { text: r.chance(0.3) ? [str()] : str() } : {}) })) : key === 'disabled' ? r.chance(0.5) : key === 'status' ? r.pick(['idle', 'error', 'busy']) : key === 'amountCents' || key === 'number' ? num() : str();
      }
      zones[id] = z;
    }
    const s = { vsa: r.chance(0.95) ? '0.9.0' : str(), type: r.chance(0.95) ? 'DynamicState' : str(), viewId: 'transfer', stateVersion: r.chance(0.95) ? r.int(9) : num(), viewToken: r.chance(0.95) ? 'v2.k1.tpa0dx.tpa12x.iuyy70P3ASdyCzEPKTjLYQ' : str(), zones };
    if (r.chance(0.05)) delete s[r.pick(Object.keys(s))];
    if (r.chance(0.03)) s.extra = 1;
    return s;
  };
  /** A structural mutation: one node replaced, removed, duplicated or given an unknown key. */
  const mutate = (value) => {
    const copy = JSON.parse(JSON.stringify(value));
    const nodes = [];
    const walk = (v, parent, key) => {
      nodes.push({ parent, key });
      if (Array.isArray(v)) for (const [i, x] of v.entries()) walk(x, v, i);
      else if (v && typeof v === 'object') for (const k of Object.keys(v)) walk(v[k], v, k);
    };
    walk(copy, null, null);
    for (let n = r.int(3) + 1; n > 0; n -= 1) {
      const { parent, key } = r.pick(nodes);
      if (!parent) continue;
      const action = r.int(5);
      if (action === 0) parent[key] = anyValue();
      else if (action === 1) Array.isArray(parent) ? parent.splice(key, 1) : delete parent[key];
      else if (action === 2 && Array.isArray(parent)) parent.splice(key, 0, parent[key]);
      else if (action === 3 && !Array.isArray(parent)) parent[r.pick(['x', 'k', 't', '__proto__', 'constructor'])] = anyValue();
      else parent[key] = r.chance(0.5) ? r.pick(TRICKY_STRINGS) : r.pick(TRICKY_NUMBERS);
    }
    return copy;
  };
  /** A byte-level mutation of the JSON text. */
  const mutateText = (text) => {
    const at = r.int(text.length + 1);
    const pieces = ['"', ',', '[', ']', '{', '}', ':', '0', '-', '1e400', '\\u0000', '\\u2028', '"__proto__":1,', 'null', ' ', '\\'];
    const k = r.int(3);
    if (k === 0) return text.slice(0, at) + r.pick(pieces) + text.slice(at);
    if (k === 1) return text.slice(0, at) + text.slice(at + 1 + r.int(3));
    return text.slice(0, at) + text.slice(at).replace(/\d+/, String(r.pick(TRICKY_NUMBERS)));
  };
  return { answer, request, state, mutate, mutateText };
}

/* ── normal forms for the comparison ── */
const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);
const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
const normalAnswer = (decoded) =>
  decoded.kind === 'error'
    ? { kind: 'error', code: decoded.error.code, message: decoded.error.message, recovery: decoded.error.recovery, ...(decoded.error.stateVersion !== undefined ? { stateVersion: decoded.error.stateVersion } : {}), ...(decoded.error.retryAfterMs !== undefined ? { retryAfterMs: decoded.error.retryAfterMs } : {}) }
    : { kind: 'success', stateVersion: decoded.response.stateVersion, ops: decoded.response.delta.ops, replayed: decoded.response.replayed, ...(decoded.response.viewToken ? { viewToken: decoded.response.viewToken } : {}), ...(decoded.response.navigate ? { navigate: decoded.response.navigate } : {}) };
const normalRequest = (r) => ({ viewId: r.viewId, event: r.event, ...(r.eventId !== undefined ? { eventId: r.eventId } : {}), stateVersion: r.stateVersion, payload: r.payload, ...(r.param !== undefined ? { param: r.param } : {}) });

async function work({ seed, count, runtimePath }) {
  const gateway = await import(join(ROOT, 'packages', 'protocol', 'dist', 'src', 'index.js'));
  const runtime = await import(runtimePath);
  const context = JSON.parse(readFileSync(join(FIXTURES, 'wire', 'context.json'), 'utf8')).manifest;
  // Two templates of our own beside the fixture's: one that writes "{10}" literally (only {0}..{9}
  // are placeholders) and one with all ten placeholders.
  const texts = [...(context.texts ?? []), 'x {0} {10}', '{0}{1}{2}{3}{4}{5}{6}{7}{8}{9}', '{0}{1}{2}{3}{4}{5}{6}{7}{8}{9}{10}'];
  const views = {
    index: { viewId: context.viewId, zones: new Set(context.zones.map((z) => z.zoneId)), texts, addresses: context.addresses },
    path: { viewId: context.viewId, zones: new Set(context.zones.map((z) => z.zoneId)), texts },
  };
  const refViews = { index: { ...views.index, zones: [...views.index.zones] }, path: { ...views.path, zones: [...views.path.zones] } };
  const TOKEN = 'v2.k1.tpa0dx.tpa12x.iuyy70P3ASdyCzEPKTjLYQ';
  const r = rng(seed);
  const g = generator(r, { manifest: context, texts, addresses: context.addresses ?? [] });
  const seeds = {
    request: read(join(FIXTURES, 'wire', 'requests', 'valid')).concat(read(join(FIXTURES, 'wire', 'requests', 'invalid'))).map((f) => f.message),
    answer: read(join(FIXTURES, 'wire', 'answers', 'valid')).concat(read(join(FIXTURES, 'wire', 'answers', 'invalid'))).map((f) => f.message),
    state: read(join(FIXTURES, 'valid')).concat(read(join(FIXTURES, 'invalid'))).filter((f) => f.message?.type === 'DynamicState' || f.document?.type === 'DynamicState').map((f) => f.message ?? f.document),
  };
  const counts = { inputs: 0, request: 0, answer: 0, state: 0, parsed: 0, accepted: { request: 0, answer: 0, state: 0 } };
  const findings = [];
  const finding = (kind, text, detail) => {
    counts.discrepancies = (counts.discrepancies ?? 0) + 1;
    if (findings.length < 50) findings.push({ kind, input: text.length > 4000 ? `${text.slice(0, 4000)}…` : text, ...detail });
  };
  for (let i = 0; i < count; i += 1) {
    const kind = r.pick(['request', 'answer', 'answer', 'state']);
    let value;
    const source = r.int(10);
    if (source < 2 && seeds[kind].length) value = r.pick(seeds[kind]);
    else value = g[kind]();
    if (source >= 2 && source < 6) value = g.mutate(value);
    let text = JSON.stringify(value);
    if (r.chance(0.2)) text = g.mutateText(text);
    counts.inputs += 1;
    counts[kind] += 1;
    const addressing = r.chance(0.8) ? 'index' : 'path';
    // 1. Parsing: three parsers, one verdict.
    const pr = reference.parse(text);
    const pg = gateway.parseJson(text);
    const pt = runtime.parseJson(text);
    if (pr.ok !== pg.ok || pg.ok !== pt.ok) {
      finding('parse', text, { reference: pr.ok, gateway: pg.ok, runtime: pt.ok });
      continue;
    }
    if (!pr.ok) continue;
    counts.parsed += 1;
    if (kind === 'request') {
      const ref = reference.request(pr.value, context, TOKEN);
      const head = gateway.readRequestHead(pg.value);
      const gw = head.ok ? gateway.decodeEventRequest(head.value, context, TOKEN) : head;
      if (ref.ok !== gw.ok || (ref.ok && !same(ref.value, normalRequest(gw.value)))) {
        finding('request', text, { reference: ref.ok ? ref.value : false, gateway: gw.ok ? normalRequest(gw.value) : gw.errors });
        continue;
      }
      if (gw.ok) {
        counts.accepted.request += 1;
        // The runtime's encoder writes what the gateway decodes back to the same request.
        const encoded = runtime.encodeEventRequest(context, { event: gw.value.event, eventId: gw.value.eventId ?? 'UYxlmyqh64e3Hycwz5NSjA', stateVersion: gw.value.stateVersion, payload: gw.value.payload, ...(gw.value.param !== undefined ? { param: gw.value.param } : {}) });
        const again = gateway.readRequestHead(JSON.parse(encoded));
        const back = again.ok ? gateway.decodeEventRequest(again.value, context, TOKEN) : again;
        if (!back.ok || !same(normalRequest(back.value), normalRequest(gw.value))) finding('request round trip', text, { encoded, back: back.ok ? normalRequest(back.value) : back.errors });
      }
    } else if (kind === 'answer') {
      const gw = gateway.checkEventAnswer(views[addressing], pg.value, 'UYxlmyqh64e3Hycwz5NSjA');
      const rt = runtime.decodeEventAnswer(views[addressing], pt.value, 'UYxlmyqh64e3Hycwz5NSjA');
      const refG = reference.answer(refViews[addressing], pr.value, 'gateway');
      const refR = reference.answer(refViews[addressing], pr.value, 'runtime');
      const g1 = gw.ok ? normalAnswer(gw.value) : false;
      const r1 = rt.ok ? normalAnswer(rt.value) : false;
      if (refG.ok !== gw.ok || (gw.ok && !same(refG.value, g1))) finding('answer (gateway)', text, { addressing, reference: refG.ok ? refG.value : false, gateway: gw.ok ? g1 : gw.errors });
      else if (refR.ok !== rt.ok || (rt.ok && !same(refR.value, r1))) finding('answer (runtime)', text, { addressing, reference: refR.ok ? refR.value : false, runtime: rt.ok ? r1 : rt.errors });
      else if (gw.ok) counts.accepted.answer += 1;
    } else {
      const ref = reference.dynamicState(pr.value);
      const gw = gateway.validateDynamicState(pg.value);
      const rt = runtime.checkDynamicState(pt.value);
      if (ref.ok !== gw.ok || gw.ok !== rt.ok) finding('dynamic state', text, { reference: ref.ok, gateway: gw.ok ? true : gw.errors, runtime: rt.ok ? true : rt.errors });
      else if (gw.ok) counts.accepted.state += 1;
    }
  }
  return { counts, findings };
}

if (isMainThread) {
  const args = process.argv.slice(2);
  const arg = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : fallback;
  };
  const inputs = Number(arg('--inputs', 1_000_000));
  const workers = Number(arg('--workers', Math.max(1, availableParallelism() - 1)));
  const seed = Number(arg('--seed', 20261201));
  const out = arg('--out', join(HERE, '.results', 'diff.json'));
  const runtimePath = await runtimeBundle();
  const started = Date.now();
  const per = Math.ceil(inputs / workers);
  const results = await Promise.all(
    Array.from({ length: workers }, (_, w) =>
      new Promise((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url), { workerData: { seed: seed + w * 7919, count: Math.min(per, inputs - w * per), runtimePath } });
        worker.once('message', resolve);
        worker.once('error', reject);
      }),
    ),
  );
  const total = { inputs: 0, request: 0, answer: 0, state: 0, parsed: 0, discrepancies: 0, accepted: { request: 0, answer: 0, state: 0 } };
  const findings = [];
  for (const { counts, findings: f } of results) {
    for (const k of ['inputs', 'request', 'answer', 'state', 'parsed']) total[k] += counts[k];
    total.discrepancies += counts.discrepancies ?? 0;
    for (const k of ['request', 'answer', 'state']) total.accepted[k] += counts.accepted[k];
    findings.push(...f);
  }
  const report = { seed, workers, seconds: Math.round((Date.now() - started) / 1000), node: process.version, ...total, findings: findings.slice(0, 200) };
  mkdirSync(join(out, '..'), { recursive: true });
  writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`diff: ${total.inputs} inputs (${total.request} requests, ${total.answer} answers, ${total.state} states; ${total.parsed} parsed; accepted ${JSON.stringify(total.accepted)}) in ${report.seconds} s on ${workers} workers: ${total.discrepancies} discrepancies`);
  process.exit(total.discrepancies ? 1 : 0);
} else {
  parentPort.postMessage(await work(workerData));
}

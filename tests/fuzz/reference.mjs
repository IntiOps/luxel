// Sprint 11 (SEC-FUZZ-DIFF): the REFERENCE grammar of VSA 0.9, written from docs/spec/vsa-0.9.md
// and not from packages/protocol: it imports nothing of the framework. The differential fuzzer
// (diff.mjs) runs it beside the gateway's decoders and the runtime's shipped decoders on the same
// inputs; all three must accept and refuse the same inputs and produce the same result.
//
// Each function returns { ok: true, value } or { ok: false }. The values are in the "decoded" form
// of the spec (zone ids, composed texts), the form the comparison uses.

export const LIMITS = Object.freeze({ messageBytes: 65_536, text: 2048, input: 512, message: 512, zones: 256, ops: 256, events: 64, items: 512, rowSlots: 16, enumIndex: 7, textIndex: 255, retryMs: 3_600_000 });
const ID = /^[a-z][a-z0-9-]{0,62}$/;
const KEY = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const EVENT_ID = /^[A-Za-z0-9_-]{16,64}$/;
const TOKEN = /^[A-Za-z0-9._-]{16,1024}$/;
const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const CODE_FORM = /^[A-Z_]{1,32}$/;
const CODES = ['STATE_CONFLICT', 'TOKEN_EXPIRED', 'TOKEN_INVALID', 'INCOMPATIBLE', 'VALIDATION', 'UNAUTHENTICATED', 'FORBIDDEN', 'RATE_LIMITED', 'PAYLOAD_TOO_LARGE', 'INSUFFICIENT_FUNDS', 'IDEMPOTENCY_MISMATCH', 'NOT_FOUND', 'INTERNAL'];
const RECOVERIES = ['none', 'retry', 'refresh', 'full-sync'];
const DEMANDED = { STATE_CONFLICT: 'refresh', TOKEN_EXPIRED: 'refresh', INCOMPATIBLE: 'full-sync', RATE_LIMITED: 'retry' };
const FORBIDDEN_KEYS = ['__proto__', 'constructor', 'prototype'];

class Refused extends Error {}
const no = () => {
  throw new Refused();
};
const ok = (value) => ({ ok: true, value });
const attempt = (fn) => {
  try {
    return ok(fn());
  } catch (error) {
    if (error instanceof Refused) return { ok: false };
    throw error;
  }
};

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isCount = (v, min = 0, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(v) && v >= min && v <= max;

/** §3.2 plain text: at most `max` UTF-16 code units, no "<" starting markup, no control or bidi characters. */
export function plainText(value, max = LIMITS.text) {
  if (typeof value !== 'string' || value.length > max) return false;
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    if (c === 0x3c) {
      const next = value[i + 1] ?? '';
      if (/[A-Za-z!/?]/.test(next)) return false;
    }
    const control = (c <= 0x08) || (c >= 0x0b && c <= 0x1f) || (c >= 0x7f && c <= 0x9f);
    const bidi = (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || c === 0x2028 || c === 0x2029;
    if (control || bidi) return false;
  }
  return true;
}

/** §3.1: the JSON text of a message: at most 64 KiB (UTF-8), no forbidden key at any depth. */
export function parse(raw) {
  if (Buffer.byteLength(raw, 'utf8') > LIMITS.messageBytes) return { ok: false };
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return { ok: false };
  }
  const walk = (v) => {
    if (Array.isArray(v)) return v.every(walk);
    if (isPlainObject(v)) return Object.keys(v).every((k) => !FORBIDDEN_KEYS.includes(k) && walk(v[k]));
    return true;
  };
  return walk(value) ? ok(value) : { ok: false };
}

/* ── §5 requests ───────────────────────────────────────────────────── */

/**
 * A request body against the manifest of its view (and the Avt header's token). Returns the event
 * request: { viewId, event, eventId?, stateVersion, payload, param? }.
 */
export function request(body, manifest, viewToken) {
  return attempt(() => {
    if (!Array.isArray(body)) no();
    const [vsa, viewId, index] = body;
    if (typeof vsa !== 'string' || !VERSION.test(vsa)) no();
    if (typeof viewId !== 'string' || !ID.test(viewId) || viewId !== manifest.viewId) no();
    if (!isCount(index, 0, LIMITS.events - 1) || index >= manifest.events.length) no();
    const decl = manifest.events[index];
    const read = decl.read === true;
    // A read: [vsa, viewId, event, stateVersion, inputs, param?]; a write has the event id at [3].
    const rest = body.slice(3);
    let eventId;
    if (!read) {
      eventId = rest.shift();
      if (typeof eventId !== 'string' || !EVENT_ID.test(eventId)) no();
    }
    const expected = 2 + (decl.param ? 1 : 0);
    if (rest.length !== expected) no();
    const [stateVersion, inputs, param] = rest;
    if (!isCount(stateVersion)) no();
    if (typeof viewToken !== 'string' || !TOKEN.test(viewToken)) no();
    if (!Array.isArray(inputs) || inputs.length !== decl.fields.length) no();
    const payload = {};
    decl.fields.forEach((field, i) => {
      const value = inputs[i];
      const zone = manifest.zones.find((z) => z.zoneId === field.name);
      if (field.type === 'rows') {
        const row = zone?.collection?.row;
        if (!row || !Array.isArray(value) || value.length > (zone.collection.maxItems ?? 0)) no();
        const keys = [];
        for (const cells of value) {
          if (!Array.isArray(cells) || cells.length !== row.inputs.length + 1) no();
          const [key, ...values] = cells;
          if (typeof key !== 'string' || !KEY.test(key) || keys.includes(key)) no();
          keys.push(key);
          values.forEach((cell, c) => {
            if (!plainText(cell, row.inputs[c]?.maxLength ?? LIMITS.input)) no();
          });
        }
        payload[field.name] = value;
        return;
      }
      const max = Math.min(LIMITS.input, zone?.input?.maxLength ?? LIMITS.input);
      if (!plainText(value, max)) no();
      payload[field.name] = value;
    });
    if (decl.param && (typeof param !== 'string' || !KEY.test(param))) no();
    return { viewId, event: decl.event, ...(read ? {} : { eventId }), stateVersion, payload, ...(decl.param ? { param } : {}) };
  });
}

/* ── §6 answers ────────────────────────────────────────────────────── */

/** §6.4 a text: a string, or a message reference [index, ...args] composed with the view's templates. */
function text(view, value, max) {
  let out;
  if (typeof value === 'string') out = value;
  else {
    if (!Array.isArray(value) || value.length === 0 || !isCount(value[0], 0, LIMITS.textIndex)) no();
    const template = view.texts?.[value[0]];
    if (typeof template !== 'string') no();
    const args = value.slice(1);
    // Placeholders are {0}..{9}; every argument must be named by its placeholder, every placeholder
    // must have its argument, and each argument is plain text of at most 512 characters.
    args.forEach((arg, i) => {
      if (typeof arg !== 'string' || !plainText(arg, LIMITS.message)) no();
      if (i > 9 || !template.includes(`{${i}}`)) no();
    });
    let missing = false;
    out = template.replace(/\{([0-9])\}/g, (_, d) => {
      const arg = args[Number(d)];
      if (arg === undefined) missing = true;
      return arg ?? '';
    });
    if (missing) no();
  }
  if (!plainText(out, max)) no();
  return out;
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const list = (v, max, each) => Array.isArray(v) && v.length <= max && v.every(each);

/** §6.3 an item (row) in wire form → its decoded form; `withKey`: the key is required. */
function item(view, value, withKey) {
  if (!isPlainObject(value)) no();
  const out = {};
  const names = { k: 'key', t: 'text', d: 'disabled', v: 'values', n: 'numbers', e: 'enums' };
  for (const [k, v] of Object.entries(value)) {
    if (!Object.hasOwn(names, k)) no();
    if (k === 'k') {
      if (typeof v !== 'string' || !KEY.test(v)) no();
      out.key = v;
    } else if (k === 't') {
      // A row has one text per text slot (a list); a plain item one text. A list whose first element
      // is a number is a message reference, i.e. one text.
      if (Array.isArray(v) && typeof v[0] !== 'number') {
        if (v.length > LIMITS.rowSlots) no();
        out.text = v.map((x) => text(view, x, LIMITS.text));
      } else out.text = text(view, v, LIMITS.text);
    } else if (k === 'd') {
      if (typeof v !== 'boolean') no();
      out.disabled = v;
    } else if (k === 'v') {
      if (!list(v, LIMITS.rowSlots, (x) => plainText(x, LIMITS.input))) no();
      out.values = v;
    } else if (k === 'n') {
      if (!list(v, LIMITS.rowSlots, finite)) no();
      out.numbers = v;
    } else {
      if (!list(v, LIMITS.rowSlots, (x) => isCount(x, 0, LIMITS.enumIndex))) no();
      out.enums = v;
    }
  }
  if (withKey && out.key === undefined) no();
  // At least one property besides the key.
  if (Object.keys(out).filter((k) => k !== 'key').length === 0) no();
  return out;
}

/** §6.2 a zone state in wire form → its decoded form (at least one property). */
function state(view, value) {
  if (!isPlainObject(value) || Object.keys(value).length === 0) no();
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    switch (k) {
      case 't':
        out.text = text(view, v, LIMITS.text);
        break;
      case 'd':
        if (typeof v !== 'boolean') no();
        out.disabled = v;
        break;
      case 's':
        if (!['i', 'p', 'e', 's'].includes(v)) no();
        out.status = { i: 'idle', p: 'processing', e: 'error', s: 'success' }[v];
        break;
      case 'v':
        if (!plainText(v, LIMITS.input)) no();
        out.value = v;
        break;
      case 'a':
        if (!Number.isSafeInteger(v)) no();
        out.amountCents = v;
        break;
      case 'o':
        if (!plainText(v, LIMITS.message)) no();
        out.overlay = v;
        break;
      case 'n':
        if (Array.isArray(v) ? !list(v, LIMITS.items, finite) : !finite(v)) no();
        out.number = v;
        break;
      case 'l': {
        if (!Array.isArray(v) || v.length > LIMITS.items) no();
        const items = v.map((x) => item(view, x, true));
        if (new Set(items.map((x) => x.key)).size !== items.length) no();
        out.items = items;
        break;
      }
      default:
        no();
    }
  }
  return out;
}

function address(view, value) {
  if (view.addresses) {
    if (!isCount(value) || value >= view.addresses.length) no();
    return view.addresses[value];
  }
  if (typeof value !== 'string' || !ID.test(value) || !view.zones.includes(value)) no();
  return value;
}

/**
 * An answer to an event. `role`: "runtime" checks an error code by its form (§6.5: a runtime MAY),
 * "gateway" against the closed list with the recovery each code demands (§6.5: a gateway MUST).
 */
export function answer(view, value, role) {
  return attempt(() => {
    if (isPlainObject(value)) {
      for (const k of Object.keys(value)) if (!['e', 'm', 'r', 'v', 'w'].includes(k)) no();
      const { e, m, r, v, w } = value;
      if (typeof e !== 'string' || !CODE_FORM.test(e)) no();
      const message = text(view, m, LIMITS.message);
      if (!RECOVERIES.includes(r)) no();
      if (v !== undefined && !isCount(v)) no();
      if (w !== undefined && !isCount(w, 0, LIMITS.retryMs)) no();
      if (role === 'gateway') {
        if (!CODES.includes(e)) no();
        if (DEMANDED[e] && r !== DEMANDED[e]) no();
        if (e === 'RATE_LIMITED' && w === undefined) no();
      }
      return { kind: 'error', code: e, message, recovery: r, ...(v !== undefined ? { stateVersion: v } : {}), ...(w !== undefined ? { retryAfterMs: w } : {}) };
    }
    if (!Array.isArray(value) || value.length < 2 || value.length > 3) no();
    const [stateVersion, rawOps, extras] = value;
    if (!isCount(stateVersion)) no();
    if (!Array.isArray(rawOps) || rawOps.length > LIMITS.ops) no();
    const ops = [];
    const targets = new Set();
    const itemZones = new Set();
    for (const raw of rawOps) {
      if (!Array.isArray(raw) || raw.length < 1 || raw.length > 4) no();
      const zoneId = address(view, raw[0]);
      let op;
      if (raw.length === 1) op = { op: 'clear', zoneId };
      else if (raw.length === 2) op = { op: 'set', zoneId, state: state(view, raw[1]) };
      else {
        const key = raw[1];
        if (typeof key !== 'string' || !KEY.test(key)) no();
        // The op names its item by its key; the state of an item op carries no key of its own.
        const st = raw[2] === 0 ? null : item(view, raw[2], false);
        if (st && st.key !== undefined) no();
        if (raw.length === 4 && (typeof raw[3] !== 'string' || (raw[3] !== '' && !KEY.test(raw[3])))) no();
        // Decoded, the state is what the wire carried (its key only when it carried one).
        if (raw.length === 3) op = st ? { op: 'item', zoneId, key, state: st } : { op: 'remove', zoneId, key };
        else op = st ? { op: 'insert', zoneId, key, state: st, after: raw[3] } : { op: 'move', zoneId, key, after: raw[3] };
        itemZones.add(zoneId);
      }
      const target = raw.length > 2 ? `${zoneId}#${raw[1]}` : zoneId;
      if (targets.has(target)) no();
      targets.add(target);
      ops.push(op);
    }
    if (ops.some((op) => (op.op === 'set' || op.op === 'clear') && itemZones.has(op.zoneId))) no();
    const out = { kind: 'success', stateVersion, ops, replayed: false };
    if (extras !== undefined) {
      if (!isPlainObject(extras)) no();
      for (const [k, v] of Object.entries(extras)) {
        if (k === 't' && typeof v === 'string' && TOKEN.test(v)) out.viewToken = v;
        else if (k === 'n' && typeof v === 'string' && ID.test(v)) out.navigate = v;
        else if (k === 'r' && v === 1) out.replayed = true;
        else no();
      }
    }
    return out;
  });
}

/* ── §4 the dynamic state (resume block, view state) ───────────────── */

function decodedItem(value) {
  if (!isPlainObject(value)) no();
  const keys = Object.keys(value);
  if (!keys.includes('key') || keys.length < 2) no();
  for (const [k, v] of Object.entries(value)) {
    if (k === 'key') {
      if (typeof v !== 'string' || !KEY.test(v)) no();
    } else if (k === 'text') {
      if (Array.isArray(v) ? !list(v, LIMITS.rowSlots, (x) => plainText(x, LIMITS.text)) : !plainText(v, LIMITS.text)) no();
    } else if (k === 'disabled') {
      if (typeof v !== 'boolean') no();
    } else if (k === 'values') {
      if (!list(v, LIMITS.rowSlots, (x) => plainText(x, LIMITS.input))) no();
    } else if (k === 'numbers') {
      if (!list(v, LIMITS.rowSlots, finite)) no();
    } else if (k === 'enums') {
      if (!list(v, LIMITS.rowSlots, (x) => isCount(x, 0, LIMITS.enumIndex))) no();
    } else no();
  }
}

function decodedState(value) {
  if (!isPlainObject(value) || Object.keys(value).length === 0) no();
  for (const [k, v] of Object.entries(value)) {
    if (k === 'text') {
      if (!plainText(v, LIMITS.text)) no();
    } else if (k === 'value') {
      if (!plainText(v, LIMITS.input)) no();
    } else if (k === 'overlay') {
      if (!plainText(v, LIMITS.message)) no();
    } else if (k === 'disabled') {
      if (typeof v !== 'boolean') no();
    } else if (k === 'status') {
      if (!['idle', 'processing', 'error', 'success'].includes(v)) no();
    } else if (k === 'amountCents') {
      if (!Number.isSafeInteger(v)) no();
    } else if (k === 'number') {
      if (Array.isArray(v) ? !list(v, LIMITS.items, finite) : !finite(v)) no();
    } else if (k === 'items') {
      if (!Array.isArray(v) || v.length > LIMITS.items) no();
      v.forEach(decodedItem);
      if (new Set(v.map((x) => x.key)).size !== v.length) no();
    } else no();
  }
}

export function dynamicState(value) {
  return attempt(() => {
    if (!isPlainObject(value)) no();
    const required = ['vsa', 'type', 'viewId', 'stateVersion', 'viewToken', 'zones'];
    const keys = Object.keys(value);
    if (keys.length !== required.length || !required.every((k) => keys.includes(k))) no();
    if (typeof value.vsa !== 'string' || !VERSION.test(value.vsa)) no();
    if (value.type !== 'DynamicState') no();
    if (typeof value.viewId !== 'string' || !ID.test(value.viewId)) no();
    if (!isCount(value.stateVersion)) no();
    if (typeof value.viewToken !== 'string' || !TOKEN.test(value.viewToken)) no();
    if (!isPlainObject(value.zones)) no();
    const ids = Object.keys(value.zones);
    if (ids.length > LIMITS.zones) no();
    for (const id of ids) {
      if (!ID.test(id)) no();
      decodedState(value.zones[id]);
    }
    return value;
  });
}

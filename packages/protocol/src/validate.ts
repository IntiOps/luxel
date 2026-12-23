// Runtime validators for the VSA documents (manifest, state) and for the decoded, internal form
// of the event wire (deltas, error answers). Closed grammar: an object with a key the schema does
// not declare is invalid; strings are bounded plain text or match a pattern; numbers are safe
// integers. No dependencies. The compact 0.6 wire itself is parsed in wire.ts, which decodes
// into these shapes and validates them here.
//
// Every schema is its own /* @__PURE__ */ constant, so a bundle keeps only what it uses (the
// runtime does not carry the request grammar, the gateway does not carry the response decoder).
import { parseExtensionKey } from './extension.js';
import {
  CAPABILITY_NAME,
  EVENT_ID,
  EVENT_NAME,
  EXTENSION_FIELD,
  EXTENSION_KEY,
  FIELD_NAME,
  hasForbiddenScheme,
  ID,
  ITEM_KEY,
  LIMITS,
  ENUM_ATTRS,
  NUMBER_AFFIX,
  NUMBER_ATTRS,
  SEMVER,
  SEMVER_RANGE,
  TOKEN,
} from './grammar.js';
import { parseJson, placeholderCount } from './codes.js';
import { reservedProblem } from './reserved.js';
import { ERROR_CODES, errorRecoveryProblem } from './error-codes.js';
import type { Delta, DynamicState, ErrorResponse, StaticManifest, VsaMessage } from './messages.js';
import { type DecodedAnswer, decodeEventAnswer, type WireView } from './wire.js';
import {
  array,
  boolean,
  type Check,
  fail,
  integer,
  isRecord,
  literal,
  object,
  oneOf,
  opt,
  pattern,
  type Result,
  record,
  req,
  run,

  text,
  url,
} from './schema.js';

/* ------------------------------------------------------------------ */
/* Grammar                                                             */
/* ------------------------------------------------------------------ */

const semver = pattern(SEMVER, 'a version x.y.z');
const id = pattern(ID, 'an identifier ([a-z][a-z0-9-]{0,62})');
const eventName = pattern(EVENT_NAME, 'an event name (e.g. form.submit)');
const token = pattern(TOKEN, 'a token ([A-Za-z0-9._-]{16,1024})');

/* @__NO_SIDE_EFFECTS__ */ const capability = (range: boolean) =>
  object({
    name: req(pattern(CAPABILITY_NAME, 'a capability name (e.g. zone.text)')),
    version: req(range ? pattern(SEMVER_RANGE, 'a version range (x.y.z, ^x.y.z or ~x.y.z)') : semver),
  });

const itemKey = pattern(ITEM_KEY, 'an item key ([a-z0-9][a-z0-9_-]{0,31})');
const actionShape = { event: req(eventName), statusZone: opt(id), busyLabel: opt(text(64)) };
/** A finite number (0.7): never NaN or Infinity. */
const finite: Check = (value, path, errors) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(errors, path, 'must be a finite number');
};
const bounds = (b: Record<string, unknown>, path: string, errors: Parameters<Check>[2]) => {
  if ((b['min'] as number) > (b['max'] as number)) fail(errors, path, 'min must not exceed max');
};
const numberSlot = {
  min: req(finite),
  max: req(finite),
  attr: req(oneOf(NUMBER_ATTRS)),
  pre: opt(pattern(NUMBER_AFFIX, 'digits, spaces, dots or minus signs')),
  post: opt(pattern(NUMBER_AFFIX, 'digits, spaces, dots or minus signs')),
};
const CLASS_VALUE = /^[a-z][a-z0-9_-]{0,47}( [a-z][a-z0-9_-]{0,47}){0,7}$/;
const enumSlot = object({ attr: req(oneOf(ENUM_ATTRS)), values: req(array(pattern(CLASS_VALUE, 'class tokens'), { min: 1, max: LIMITS.maxEnumValues })) });
let inputDeclCache: Check | undefined;
function inputDecl(): Check {
  inputDeclCache ??= object(
    {
      inputType: req(oneOf(['text', 'money', 'secret', 'integer', 'date', 'select'])),
      maxLength: req(integer(1, LIMITS.maxInputLength)),
      required: req(boolean),
      autocomplete: opt(oneOf(['off', 'username', 'current-password'])),
      placeholder: opt(text(64)),
      min: opt(integer(Number.MIN_SAFE_INTEGER)),
      max: opt(integer(Number.MIN_SAFE_INTEGER)),
      maxOptions: opt(integer(1, LIMITS.maxItems)),
    },
    (input, path, errors) => {
      const type = input['inputType'];
      if ((Object.hasOwn(input, 'min') || Object.hasOwn(input, 'max')) && type !== 'integer') fail(errors, `${path}.min`, 'only for integer inputs');
      if (type === 'select' !== Object.hasOwn(input, 'maxOptions')) fail(errors, `${path}.maxOptions`, 'required for select inputs, forbidden otherwise');
      if (Object.hasOwn(input, 'min') && Object.hasOwn(input, 'max')) bounds(input, path, errors);
    },
  );
  return inputDeclCache;
}

let zoneDeclCache: Check | undefined;
function zoneDecl(): Check {
  zoneDeclCache ??= object(
  {
    zoneId: req(id),
    kind: req(oneOf(['text', 'money', 'input', 'action', 'status', 'link', 'collection', 'number'])),
    label: opt(text(256)),
    input: opt(inputDecl()),
    action: opt(
      object({
        ...actionShape,
        onSuccess: opt(
          object({
            clear: opt(array(id, { min: 1, max: LIMITS.maxFields })),
            focus: opt(id),
          }),
        ),
      }),
    ),
    href: opt(url),
    collection: opt(
      object(
        {
          itemKind: req(oneOf(['action', 'text', 'row'])),
          maxItems: req(integer(1, LIMITS.maxItems)),
          action: opt(object(actionShape)),
          row: opt(
            object(
              {
                texts: req(integer(0, LIMITS.maxRowSlots)),
                inputs: req(array(inputDecl(), { max: LIMITS.maxRowSlots })),
                numbers: req(array(object(numberSlot, bounds), { max: LIMITS.maxRowSlots })),
                enums: req(array(enumSlot, { max: LIMITS.maxRowSlots })),
                actions: req(array(object(actionShape), { max: LIMITS.maxRowSlots })),
                change: opt(object(actionShape)),
              },
              (r, path, errors) => {
                const parts = (r['texts'] as number) + (r['inputs'] as unknown[]).length + (r['numbers'] as unknown[]).length + (r['enums'] as unknown[]).length + (r['actions'] as unknown[]).length;
                if (parts < 1 || parts > LIMITS.maxRowSlots) fail(errors, path, `a row has 1 to ${LIMITS.maxRowSlots} parts`);
                if (r['change'] !== undefined && (r['inputs'] as unknown[]).length === 0) fail(errors, `${path}.change`, 'a row without inputs never changes');
              },
            ),
          ),
        },
        (c, path, errors) => {
          if ((c['itemKind'] === 'action') !== Object.hasOwn(c, 'action')) fail(errors, `${path}.action`, 'required for action items, forbidden otherwise');
          if ((c['itemKind'] === 'row') !== Object.hasOwn(c, 'row')) fail(errors, `${path}.row`, 'required for row items, forbidden otherwise');
        },
      ),
    ),
    number: opt(object({ ...numberSlot, list: opt(integer(1, LIMITS.maxItems)) }, bounds)),
  },
  (zone, path, errors) => {
    const kind = zone['kind'];
    const needs = { input: 'input', action: 'action', link: 'href', collection: 'collection', number: 'number' } as const;
    for (const [k, field] of Object.entries(needs)) {
      if (kind === k && !Object.hasOwn(zone, field)) fail(errors, `${path}.${field}`, `is required for kind "${k}"`);
      if (kind !== k && Object.hasOwn(zone, field)) fail(errors, `${path}.${field}`, `only allowed for kind "${k}"`);
    }
  },
);
  return zoneDeclCache;
}

let eventDeclCache: Check | undefined;
function eventDecl(): Check {
  eventDeclCache ??= object({
  event: req(eventName),
  fields: req(array(object({ name: req(pattern(FIELD_NAME, 'a field name')), type: req(oneOf(['text', 'money', 'rows'])) }), { max: LIMITS.maxFields })),
  param: opt(object({ type: req(literal('key')), collection: req(id) })),
  // 0.9 (ADR-050): only `true`; a write omits the key.
  read: opt((value, path, errors) => {
    if (value !== true) fail(errors, path, 'must be true (omit it for a write)');
  }),
});
  return eventDeclCache;
}

/* ── extensions (opaque to the core, §5.1) ───────────────────────── */

/**
 * A capability extension's payload, checked only generically: every string is
 * bounded plain text with no forbidden URL scheme, every number a safe integer,
 * no null, bounded depth and size. Its own closed grammar is the extension's.
 */
/* @__NO_SIDE_EFFECTS__ */ const opaque = (depth: number): Check =>
  (value, path, errors) => {
    if (typeof value === 'string') {
      text()(value, path, errors);
      if (hasForbiddenScheme(value)) fail(errors, path, 'forbidden URL scheme');
      return;
    }
    if (typeof value === 'number') return integer(Number.MIN_SAFE_INTEGER)(value, path, errors);
    if (typeof value === 'boolean') return;
    if (depth >= LIMITS.maxExtensionDepth) return fail(errors, path, `nested deeper than ${LIMITS.maxExtensionDepth}`);
    if (Array.isArray(value)) return array(opaque(depth + 1), { max: LIMITS.maxExtensionEntries })(value, path, errors);
    if (isRecord(value)) return record(EXTENSION_FIELD, opaque(depth + 1), LIMITS.maxExtensionEntries)(value, path, errors);
    fail(errors, path, 'must be a string, an integer, a boolean, an array or an object');
  };

const extensionPayload: Check = (value, path, errors) => {
  if (!isRecord(value)) return fail(errors, path, 'must be an object');
  opaque(0)(value, path, errors);
};

let itemStateCache: Check | undefined;
function itemState(): Check {
  const texts: Check = (value, path, errors) => (Array.isArray(value) ? array(text(), { max: LIMITS.maxRowSlots })(value, path, errors) : text()(value, path, errors));
  itemStateCache ??= object(
  {
    key: req(itemKey),
    text: opt(texts),
    disabled: opt(boolean),
    values: opt(array(text(LIMITS.maxInputLength), { max: LIMITS.maxRowSlots })),
    numbers: opt(array(finite, { max: LIMITS.maxRowSlots })),
    enums: opt(array(integer(0, LIMITS.maxEnumValues - 1), { max: LIMITS.maxRowSlots })),
  },
  (item, path, errors) => {
    if (Object.keys(item).length === 1) fail(errors, path, 'must set at least one property besides key');
  },
);
  return itemStateCache;
}

let zoneStateCache: Check | undefined;
export function zoneState(): Check {
  zoneStateCache ??= object(
  {
    items: opt(
      (value, path, errors) => {
        array(itemState(), { max: LIMITS.maxItems })(value, path, errors);
        if (Array.isArray(value)) {
          const keys = value.map((i) => (isRecord(i) ? i['key'] : undefined));
          if (new Set(keys).size !== keys.length) fail(errors, path, 'duplicate item key');
        }
      },
    ),
    number: opt((value, path, errors) => (Array.isArray(value) ? array(finite, { max: LIMITS.maxItems })(value, path, errors) : finite(value, path, errors))),
    text: opt(text()),
    value: opt(text(LIMITS.maxInputLength)),
    amountCents: opt(integer(Number.MIN_SAFE_INTEGER)),
    disabled: opt(boolean),
    status: opt(oneOf(['idle', 'processing', 'error', 'success'])),
    overlay: opt(text(512)),
  },
  (state, path, errors) => {
    if (Object.keys(state).length === 0) fail(errors, path, 'must set at least one property');
  },
);
  return zoneStateCache;
}

const position: Check = (value, path, errors) => {
  if (value !== '') itemKey(value, path, errors);
};
/** An item op's state: an item without its key (validated as an item, the key added). */
const itemOpState: Check = (value, path, errors) => (isRecord(value) ? itemState()({ ...value, key: 'k' }, path, errors) : fail(errors, path, 'must be an object'));

export const deltaOp: Check = (value, path, errors) => {
  const op = isRecord(value) ? value['op'] : undefined;
  if (op === 'clear') {
    object({ op: req(literal('clear')), zoneId: req(id) })(value, path, errors);
  } else if (op === 'item') {
    object({ op: req(literal('item')), zoneId: req(id), key: req(itemKey), state: req(itemOpState) })(value, path, errors);
  } else if (op === 'insert') {
    object({ op: req(literal('insert')), zoneId: req(id), key: req(itemKey), state: req(itemOpState), after: req(position) })(value, path, errors);
  } else if (op === 'remove') {
    object({ op: req(literal('remove')), zoneId: req(id), key: req(itemKey) })(value, path, errors);
  } else if (op === 'move') {
    object({ op: req(literal('move')), zoneId: req(id), key: req(itemKey), after: req(position) })(value, path, errors);
  } else {
    object({ op: req(literal('set')), zoneId: req(id), state: req(zoneState()) })(value, path, errors);
  }
};



const messageForm: Check = (value, path, errors) => {
  text(512)(value, path, errors);
  if (typeof value === 'string' && placeholderCount(value) === null) fail(errors, path, 'placeholders must be {0}…{n} without gaps');
};

let manifestSchemaCache: Check | undefined;
function manifestSchema(): Check {
  manifestSchemaCache ??= object(
  {
    vsa: req(semver),
    type: req(literal('StaticManifest')),
    manifestVersion: req(semver),
    viewId: req(id),
    title: req(text(256)),
    requires: req(array(capability(true), { min: 1, max: LIMITS.maxCapabilities })),
    optional: req(array(capability(true), { max: LIMITS.maxCapabilities })),
    trustDomain: req(id),
    dataClass: req(oneOf(['public', 'internal', 'confidential', 'restricted'])),
    zones: req(array(zoneDecl(), { min: 1, max: LIMITS.maxZones })),
    events: req(array(eventDecl(), { max: LIMITS.maxEvents })),
    fallbacks: opt(
      array(
        object({
          capability: req(pattern(CAPABILITY_NAME, 'a capability name')),
          use: req(pattern(CAPABILITY_NAME, 'a capability name')),
        }),
        { max: 8 },
      ),
    ),
    extensions: opt(record(EXTENSION_KEY, extensionPayload, LIMITS.maxExtensions)),
    messages: opt(object({ network: opt(text(256)), unexpected: opt(text(256)) })),
    addresses: opt(array(id, { min: 1, max: LIMITS.maxZones })),
    texts: opt(array(messageForm, { min: 1, max: LIMITS.maxTexts })),
  },
    (m, path, errors) => {
      type Act = { event: string; statusZone?: string; onSuccess?: { clear?: string[]; focus?: string } };
      const zones = m['zones'] as { zoneId: string; kind: string; action?: Act; collection?: { action?: Act; row?: { actions: Act[]; change?: Act } } }[];
      const kindOf = new Map(zones.map((z) => [z.zoneId, z.kind]));
      const eventList = m['events'] as { event: string; param?: { collection: string } }[];
      const paramOf = new Map(eventList.map((e) => [e.event, e.param?.collection]));
      zones.forEach((zone, index) => {
        const row = zone.collection?.row;
        for (const [where, action] of [
          ['action', zone.action] as const,
          ['collection.action', zone.collection?.action] as const,
          // 0.7: each action of a row, and its change event, are sent by the row (with its key).
          ...(row?.actions ?? []).map((a, i) => [`collection.row.actions[${i}]`, a] as const),
          ...(row?.change ? [['collection.row.change', row.change] as const] : []),
        ]) {
          if (!action) continue;
          if (action.statusZone !== undefined && kindOf.get(action.statusZone) !== 'status') {
            fail(errors, `${path}.zones[${index}].${where}.statusZone`, 'must name a zone of kind "status"');
          }
          // A parameterized event is sent by the items of its collection, and only by them.
          const param = paramOf.get(action.event);
          const ownCollection = where.startsWith('collection.') ? zone.zoneId : undefined;
          if (paramOf.has(action.event) && param !== ownCollection) {
            fail(errors, `${path}.zones[${index}].${where}.event`, ownCollection ? 'must declare param on this collection' : 'a parameterized event is sent by collection items only');
          }
        }
        // Local transitions touch presentation only.
        for (const target of zone.action?.onSuccess?.clear ?? []) {
          if (kindOf.get(target) !== 'input') fail(errors, `${path}.zones[${index}].action.onSuccess.clear`, `"${target}" is not an input zone`);
        }
        const focus = zone.action?.onSuccess?.focus;
        if (focus !== undefined && !['input', 'action'].includes(kindOf.get(focus) ?? '')) {
          fail(errors, `${path}.zones[${index}].action.onSuccess.focus`, `"${focus}" is not an input or action zone`);
        }
      });
      eventList.forEach((event, index) => {
        if (event.param && kindOf.get(event.param.collection) !== 'collection') fail(errors, `${path}.events[${index}].param.collection`, 'must name a zone of kind "collection"');
      });
      const rowZones = new Set(zones.filter((z) => z.collection?.row).map((z) => z.zoneId));
      for (const [index, event] of (m['events'] as { fields: { name: string; type: string }[] }[]).entries()) {
        for (const field of event.fields) {
          // 0.7: a rows field is the rows of a row collection of the same name.
          if (field.type === 'rows' ? !rowZones.has(field.name) : kindOf.get(field.name) !== 'input') {
            fail(errors, `${path}.events[${index}].fields`, `field "${field.name}" has no ${field.type === 'rows' ? 'row collection' : 'input zone'} of that name`);
          }
        }
      }
      // An extension belongs to a declared capability, in the declared major version.
      const declared = [...(m['requires'] as { name: string; version: string }[]), ...(m['optional'] as { name: string; version: string }[])];
      for (const key of Object.keys((m['extensions'] as Record<string, unknown> | undefined) ?? {})) {
        const parsed = parseExtensionKey(key) as { capability: string; major: number };
        const capability = declared.find((c) => c.name === parsed.capability);
        if (!capability) {
          fail(errors, `${path}.extensions.${key}`, `capability "${parsed.capability}" is not declared in requires or optional`);
        } else if (Number(capability.version.replace(/^[\^~]/, '').split('.')[0]) !== parsed.major) {
          fail(errors, `${path}.extensions.${key}`, `major ${parsed.major} does not match the declared range ${capability.version}`);
        }
      }
      const seen = new Set<string>();
      zones.forEach((zone, index) => {
        if (seen.has(zone.zoneId)) fail(errors, `${path}.zones[${index}].zoneId`, 'duplicate zoneId in view');
        seen.add(zone.zoneId);
      });
      const events = new Set((m['events'] as { event: string }[]).map((e) => e.event));
      if (events.size !== (m['events'] as unknown[]).length) fail(errors, `${path}.events`, 'duplicate event');
      zones.forEach((zone, index) => {
        if (zone.action && !events.has(zone.action.event)) {
          fail(errors, `${path}.zones[${index}].action.event`, 'refers to an undeclared event');
        }
        if (zone.collection?.action && !events.has(zone.collection.action.event)) {
          fail(errors, `${path}.zones[${index}].collection.action.event`, 'refers to an undeclared event');
        }
        for (const event of [...(zone.collection?.row?.actions ?? []), ...(zone.collection?.row?.change ? [zone.collection.row.change] : [])].map((a) => a.event)) {
          if (!events.has(event)) fail(errors, `${path}.zones[${index}].collection.row`, `refers to an undeclared event "${event}"`);
        }
      });
      for (const key of ['requires', 'optional'] as const) {
        const names = (m[key] as { name: string }[]).map((c) => c.name);
        if (new Set(names).size !== names.length) fail(errors, `${path}.${key}`, 'duplicate capability');
      }
      // 0.6: an address table names zones of this view, each once.
      const addresses = m['addresses'] as string[] | undefined;
      if (addresses) {
        if (new Set(addresses).size !== addresses.length) fail(errors, `${path}.addresses`, 'a zone appears twice');
        addresses.forEach((zoneId, index) => {
          if (!kindOf.has(zoneId)) fail(errors, `${path}.addresses[${index}]`, 'is not a zone of this view');
        });
      }
      // 0.10.0 (ADR-073): the reserved names of "the load again" are declared together, in their one shape.
      const reserved = reservedProblem(m as unknown as StaticManifest);
      if (reserved) fail(errors, `${path}.zones`, reserved);
    },
);
  return manifestSchemaCache;
}

let stateSchemaCache: Check | undefined;
function stateSchema(): Check {
  stateSchemaCache ??= object({
  vsa: req(semver),
    type: req(literal('DynamicState')),
  viewId: req(id),
  stateVersion: req(integer()),
  viewToken: req(token),
  zones: req(record(ID, zoneState(), LIMITS.maxZones)),
});
  return stateSchemaCache;
}

/** A delta after decoding (internal form): versions in order, one op per zone or item. */
let deltaSchemaCache: Check | undefined;
export function deltaSchema(): Check {
  deltaSchemaCache ??= object(
  {
    vsa: req(semver),
    type: req(literal('Delta')),
    viewId: req(id),
    // 0.7: the version after the delta, as the server derived it (no "from + 1").
    stateVersion: req(integer()),
    // 0.7.1 (Sprint 8): an answer may change nothing (a poll when nothing is newer than the page).
    ops: req(array(deltaOp, { min: 0, max: LIMITS.maxOps })),
  },
  (d, path, errors) => {
    // One op per zone, except item ops (item, insert, remove, move): several per collection, one
    // per item key, and never mixed with a `set` or `clear` of that same collection.
    const ops = d['ops'] as { op: string; zoneId: string; key?: string }[];
    const isItem = (op: { op: string }) => op.op !== 'set' && op.op !== 'clear';
    const ids = ops.map((op) => (isItem(op) ? `${op.zoneId}#${op.key}` : op.zoneId));
    if (new Set(ids).size !== ids.length) fail(errors, `${path}.ops`, 'a zone (or an item) appears in more than one op');
    const itemZones = new Set(ops.filter(isItem).map((op) => op.zoneId));
    if (ops.some((op) => !isItem(op) && itemZones.has(op.zoneId))) fail(errors, `${path}.ops`, 'item ops cannot be mixed with set or clear of the same zone');
  },
);
  return deltaSchemaCache;
}



/** An error answer after decoding (internal form). */
let errorSchemaCache: Check | undefined;
export function errorSchema(): Check {
  errorSchemaCache ??= object(
  {
    vsa: req(semver),
    type: req(literal('ErrorResponse')),
    code: req(oneOf(ERROR_CODES)),
    message: req(text(512)),
    recovery: req(oneOf(['none', 'retry', 'refresh', 'full-sync'])),
    viewId: opt(id),
    eventId: opt(pattern(EVENT_ID, 'an event id')),
    stateVersion: opt(integer()),
    retryAfterMs: opt(integer(0, 3_600_000)),
  },
  (e, path, errors) => {
    const problem = errorRecoveryProblem(e['code'] as string, e['recovery'] as string, Object.hasOwn(e, 'retryAfterMs'));
    if (problem) fail(errors, `${path}.recovery`, problem);
  },
);
  return errorSchemaCache;
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

export const validateStaticManifest = (value: unknown): Result<StaticManifest> => run(manifestSchema(), value);
export const validateDynamicState = (value: unknown): Result<DynamicState> => run(stateSchema(), value);
export const validateDelta = (value: unknown): Result<Delta> => run(deltaSchema(), value);

export const validateErrorResponse = (value: unknown): Result<ErrorResponse> => run(errorSchema(), value);

/**
 * The strict check of an answer, for the server side and the conformance fixtures (Sprint 7): the
 * wire decoder (what the browser runs), plus the reference grammar of an error answer (closed set
 * of codes, the recovery each code demands). The browser's decoder checks a code only by its form
 * to stay within the core's byte budget; the gateway never sends what this refuses.
 */
export function checkEventAnswer(view: WireView, value: unknown, eventId: string): Result<DecodedAnswer> {
  const decoded = decodeEventAnswer(view, value, eventId);
  if (!decoded.ok || decoded.value.kind !== 'error') return decoded;
  const strict = validateErrorResponse(decoded.value.error);
  return strict.ok ? decoded : strict;
}

/** Validates a VSA document, dispatching on its `type` (StaticManifest or DynamicState). */
export function validateMessage(value: unknown): Result<VsaMessage> {
  if (!isRecord(value)) return { ok: false, errors: [{ path: '$', message: 'must be an object' }] };
  const type = value['type'];
  if (type === 'StaticManifest') return validateStaticManifest(value);
  if (type === 'DynamicState') return validateDynamicState(value);
  return { ok: false, errors: [{ path: '$.type', message: 'unknown message type' }] };
}

/** Size-checks, parses and validates a VSA document received as text. */
export function parseMessage(raw: string): Result<VsaMessage> {
  const parsed = parseJson(raw);
  return parsed.ok ? validateMessage(parsed.value) : parsed;
}

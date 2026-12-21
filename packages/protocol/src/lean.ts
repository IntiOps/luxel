// Compact checks for what the browser receives with user data (Sprint 6, ADR-016): a zone state,
// a DynamicState (resume block, resync) and an error answer. The same closed grammar as the
// reference validators in validate.ts, written without the generic schema toolkit so the runtime
// module stays small. scripts/fixtures.test.mjs runs every DynamicState fixture through both and
// requires the same verdict; the wire fixtures exercise the rest.
import { FORBIDDEN_KEYS, ID, ITEM_KEY, MAX_ENUM_INDEX, MAX_INPUT_LENGTH, MAX_ITEMS, MAX_ROW_SLOTS, MAX_TEXT_LENGTH, MAX_ZONES, plainTextProblem, SEMVER, TOKEN } from './grammar.js';
import type { DynamicState, ZoneState } from './messages.js';
import { isRecord, type Result } from './schema.js';

export const isInt = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const FORBIDDEN = FORBIDDEN_KEYS;
/** A rule returns null, a problem, or a full "<path> <problem>" (starting with "$"). */
type Rule = (value: unknown, path: string) => string | null;
const text = (max: number): Rule => (v) => (typeof v === 'string' ? plainTextProblem(v, max) : 'string');
const bool: Rule = (v) => (typeof v === 'boolean' ? null : 'boolean');

/** Closed object: every key has a rule, at least one key; `required` keys must be present. */
function fields(value: unknown, rules: Record<string, Rule>, path: string, required?: string): string | null {
  if (!isRecord(value)) return `${path} object`;
  const keys = Object.keys(value);
  if (keys.length === (required ? 1 : 0)) return `${path} empty`;
  if (required && !keys.includes(required)) return `${path}.${required} required`;
  for (const k of keys) {
    const rule = Object.hasOwn(rules, k) && !FORBIDDEN.has(k) ? rules[k] : undefined;
    if (!rule) return `${path}.${k} unknown field`;
    const problem = rule(value[k], `${path}.${k}`);
    if (problem) return problem.startsWith('$') ? problem : `${path}.${k} ${problem}`;
  }
  return null;
}

/** A finite number (0.7 number slots): no NaN, no Infinity. Never computed with in the browser. */
const num: Rule = (v) => (typeof v === 'number' && Number.isFinite(v) ? null : 'number');
/** A bounded list, each element checked by `rule` (0.7 row slots). */
const list =
  (rule: Rule, max: number = MAX_ROW_SLOTS): Rule =>
  (v) =>
    Array.isArray(v) && v.length <= max ? (v.map((x) => rule(x, '')).find((p) => p) ?? null) : 'list';
const itemText = text(MAX_TEXT_LENGTH);
const ITEM: Record<string, Rule> = {
  key: (v) => (typeof v === 'string' && ITEM_KEY.test(v) ? null : 'item key'),
  text: (v, p) => (Array.isArray(v) ? list(itemText)(v, p) : itemText(v, p)),
  disabled: bool,
  values: list(text(MAX_INPUT_LENGTH)),
  numbers: list(num),
  enums: list((v) => (isInt(v, 0, MAX_ENUM_INDEX) ? null : 'enum')),
};
const STATE: Record<string, Rule> = {
  number: (v, p) => (Array.isArray(v) ? list(num, MAX_ITEMS)(v, p) : num(v, p)),
  text: text(MAX_TEXT_LENGTH),
  value: text(MAX_INPUT_LENGTH),
  overlay: text(512),
  amountCents: (v) => (isInt(v, Number.MIN_SAFE_INTEGER) ? null : 'integer'),
  disabled: bool,
  status: (v) => (['idle', 'processing', 'error', 'success'].includes(v as string) ? null : 'one of'),
  items: (v, path) => {
    if (!Array.isArray(v) || v.length > MAX_ITEMS) return 'list';
    for (const [i, item] of v.entries()) {
      const problem = fields(item, ITEM, `${path}[${i}]`, 'key');
      if (problem) return problem;
    }
    return new Set(v.map((item) => (item as { key: string }).key)).size === v.length ? null : 'duplicate item key';
  },
};

/** null when `value` is a valid item (key and at least one more property); otherwise "<path> <problem>". */
export const itemProblem = (value: unknown, path = '$'): string | null => fields(value, ITEM, path, 'key');

/** null when `value` is a valid ZoneState; otherwise "<path> <problem>". */
export const zoneStateProblem = (value: unknown, path = '$'): string | null => fields(value, STATE, path);

const pattern = (regex: RegExp, what: string): Rule => (v) => (typeof v === 'string' && regex.test(v) ? null : what);
const DOCUMENT: Record<string, Rule> = {
  vsa: pattern(SEMVER, 'version'),
  type: (v) => (v === 'DynamicState' ? null : 'type'),
  viewId: pattern(ID, 'id'),
  stateVersion: (v) => (isInt(v) ? null : 'integer'),
  viewToken: pattern(TOKEN, 'token'),
  zones: (v, path) => {
    if (!isRecord(v)) return 'object';
    const ids = Object.keys(v);
    if (ids.length > MAX_ZONES) return 'too many';
    for (const id of ids) {
      if (FORBIDDEN.has(id) || !ID.test(id)) return `${path}.${id} invalid key`;
      const problem = zoneStateProblem(v[id], `${path}.${id}`);
      if (problem) return problem;
    }
    return null;
  },
};

/** A DynamicState, checked with the same grammar as validateDynamicState. */
export function checkDynamicState(value: unknown): Result<DynamicState> {
  const missing = isRecord(value) ? Object.keys(DOCUMENT).find((k) => !Object.hasOwn(value, k)) : undefined;
  const problem = missing ? `$.${missing} required` : fields(value, DOCUMENT, '$');
  if (!problem) return { ok: true, value: value as DynamicState };
  const [path, ...rest] = problem.split(' ');
  return { ok: false, errors: [{ path: path as string, message: rest.join(' ') }] };
}

/** For callers that build a state from parts (the resumed page) and want one verdict. */
export const isZoneState = (value: unknown): value is ZoneState => zoneStateProblem(value) === null;

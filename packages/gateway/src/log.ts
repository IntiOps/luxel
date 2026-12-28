// Allowlist logging (owner decision (1) of 2026-12-05, ADR-065). Every framework sink writes through `safeRecord`: an
// event of LOG_EVENTS and only the fields of FIELDS, each value of its kind; the keys written are FIELDS' own, never a
// caller's, and anything else is dropped and counted. No path, query, message, stack or app-chosen name reaches a line.
import { randomBytes } from 'node:crypto';
import { ERROR_CODES } from '@luxel-framework/protocol';
import { PROVENANCE_LEVEL_LABELS } from './cli.js';

export type LogLevel = 'info' | 'warn' | 'error';

/** Every event a framework line may name. */
export const LOG_EVENTS = [
  'luxel.access', 'luxel.request', 'luxel.failure', 'luxel.logout', 'luxel.adapter.contract',
  'luxel.response.refused', 'luxel.revoked', 'luxel.limit', 'luxel.start', 'luxel.shutdown', 'luxel.log.invalid',
  'luxel.session.check', 'luxel.session.close', 'luxel.session.store', 'luxel.matrix.refused', 'luxel.page',
  'luxel.page.stream', 'luxel.dev.session-file', 'luxel.dev.sweep', 'luxel.identity.jwks', 'luxel.identity.refused',
  'luxel.identity.failure', 'luxel.identity.store', 'luxel.identity.untrusted-headers',
  'luxel.identity.session.opened', 'luxel.identity.session.closed', 'luxel.identity.session.close', 'luxel.surface',
  'luxel.surface.manifest', 'luxel.surface.refused', 'luxel.session.undone', 'luxel.session.undo',
  'luxel.session.orphan', 'luxel.session.confirm', 'luxel.identity.session.undone', 'luxel.identity.session.undo',
  'luxel.identity.session.orphan', 'luxel.identity.session.confirm',
  'luxel.clock.measured', 'luxel.clock.skew', 'luxel.clock.unmeasured',
  'luxel.text.replaced',
  // ADR-072: one line per answer sent in parts (how many, how many were sent, when the first and the last left, how it ended).
  'luxel.parts',
  // ADR-075: a node's snapshot of the containment list changed; the readability of a control list (either list).
  'luxel.containment', 'luxel.control.list',
] as const;
export type LogEvent = (typeof LOG_EVENTS)[number];

/** The refusals of a token (jwt.ts `JwtRefusal`). */
const JWT_REFUSALS = ['malformed', 'algorithm', 'kid', 'signature', 'issuer', 'audience', 'authorized-party', 'expired', 'not-yet-valid', 'claims', 'unavailable'];
/** Every `reason` a line may give: fixed words of the framework. */
export const LOG_REASONS: readonly string[] = Object.freeze([
  ...JWT_REFUSALS,
  // Why a session opened for a request was ended (the response gate's exits).
  ...['closed', 'refused', 'another-response', 'failure', 'undo', 'unconfirmed', 'no-session'],
  ...['outage', 'outlived', 'credential'].flatMap((why) => [why, `${why}-at-confirmation`, `${why}-after-confirmation`]),
  // Why the identity gate closes a session it carries.
  ...['late', 'no-token', 'another-subject', 'unbound', 'principal', 'sign-out', ...JWT_REFUSALS.map((reason) => `token-${reason}`)],
  ...['network', 'status', 'too-large', 'invalid', 'start-up-fetch', 'close-failed', 'rate-limited', 'rate-limited-address', 'revoked-at-open'],
  ...['session-gone', 'principal-threw', 'gate-failed', 'id-not-kept', 'identity-key-not-kept', 'unchecked-session', 'client-left'],
  ...['closed-again-refused', 'closed-again-gate-failed', 'closed-again-client-left', 'check-failed', 'epoch-unreadable', 'close-unacknowledged'],
  ...['response-gate', 'response-gate-write', 'undo-unacknowledged', 'undo-retried', 'gone-at-confirmation', 'confirm-unacknowledged'],
  ...['confirm-unsettled', 'stream-after-start', 'policy', 'credential-in-body', 'protected-value'],
  ...['clock-skew', 'clock-timeout', 'clock-failed', 'clock-invalid', 'clock-undecided'],
  // ADR-072: how an answer in parts ended, why a part was refused, and an answer sent whole for want of tokens.
  ...['parts', 'part', 'part-complete', 'part-failed', 'part-limit', 'part-refused', 'part-session', 'part-head-refused', 'part-client-left', 'part-failure', 'part-whole'],
  // ADR-073 (amendment A1): a document answered whole because its page's JavaScript budget has no room for the parts module.
  'part-budget',
  // ADR-075 (decision 18, A1.4, A1.6, A2.1): what a node says about containment. Fixed words; never a target.
  ...['containment-applied', 'containment-released', 'containment-expired', 'unknown-level', 'unknown-target'],
  ...['list-unreadable', 'list-readable', 'list-stale-ceiling', 'list-writable', 'ack-failed'],
  ...['contained-read-only', 'contained-event', 'contained-view', 'contained-stale'],
]);

/** The matched route of a request: a framework template, a key of the app's route table (registerRoutes), or "unmatched". */
const ROUTES = new Set<string>(['unmatched', '/_luxel/view/:viewId', '/_luxel/event', '/_luxel/logout', '/_luxel/m/:manifest', '/:asset', '/healthz', '/favicon.ico', '/__luxel_timing']);
/** The keys of an app's route table (configuration): a route is logged only when it IS a known key, never a path. */
export function registerRoutes(keys: Iterable<string>): void {
  for (const key of keys) if (typeof key === 'string' && /^\/[A-Za-z0-9._~/-]{0,200}$/.test(key) && !credentialShaped(key)) ROUTES.add(key);
}
/**
 * What may be a session id, a store key or a JWT segment of ANY request: a run of 43 or more base64url characters (the
 * grammar of a bundled store's session id and of its store key, `[A-Za-z0-9_-]{43}`, whatever its letters: a random id
 * can be all lowercase), or a run of 32 or more with 2 digits or 4 capitals.
 */
export const credentialShaped = (text: string): boolean => (text.match(/[\w-]{32,}/g) ?? []).some((run) => run.length >= 43 || /\d\D*\d|[A-Z](?:[^A-Z]*[A-Z]){3}/.test(run));
/** The route label a line carries: a known route (ROUTES), else "unmatched" (never a path, never a credential-shaped key). */
export const routeLabel = (route: string): string => (ROUTES.has(route) ? route : 'unmatched');
export const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'OTHER'] as const;
export type Method = (typeof METHODS)[number];
export const methodOf = (method: string | undefined): Method => ((METHODS as readonly string[]).includes(method ?? '') ? (method as Method) : 'OTHER');

/** The family labels of untrusted identity headers (identity.ts UNTRUSTED, and the other token headers). */
const HEADER_FAMILIES = ['x-user-*', 'x-actor', 'x-forwarded-user', 'x-auth-request-*', 'remote-user', 'x-principal', 'cf-access-authenticated-user-email', 'authorization', 'x-forwarded-access-token', 'cf-access-jwt-assertion'];
/** The framework's own codes a failure may carry (any other `code` is "uncoded"). */
export const LUXEL_CODES: readonly string[] = [
  'LUXEL-M001', 'LUXEL-M002', 'LUXEL-L001', 'LUXEL-E029', 'LUXEL-E055', 'LUXEL-E056', 'LUXEL-E070', 'LUXEL-E071',
  'LUXEL-C001', 'LUXEL-C002', 'LUXEL-S047', 'LUXEL-S048', 'LUXEL-S049', 'LUXEL-W005',
];
const KINDS = ['memory', 'postgres', 'delegated', 'bindings', 'custom'];
const ENVS = ['production', 'development', 'test', 'other'];

type Check = (value: unknown) => boolean;
const count: Check = (value) => Number.isSafeInteger(value) && (value as number) >= 0;
const amount: Check = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const signedAmount: Check = (value) => typeof value === 'number' && Number.isFinite(value);
const flag: Check = (value) => typeof value === 'boolean';
const oneOf = (list: readonly string[]): Check => (value) => typeof value === 'string' && list.includes(value);
const like = (pattern: RegExp): Check => (value) => typeof value === 'string' && pattern.test(value);

/** The allowlist: each field a line may carry and the kind of its value. */
const FIELDS = {
  reqId: like(/^r-[0-9a-f]{24}$/),
  ref: like(/^e-[0-9a-f]{16}$/),
  route: (value: unknown) => typeof value === 'string' && ROUTES.has(value),
  method: oneOf(METHODS),
  status: (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 100 && (value as number) <= 599,
  ms: amount,
  code: oneOf([...ERROR_CODES, ...LUXEL_CODES]),
  error: oneOf(['uncoded', ...LUXEL_CODES]),
  reason: oneOf(LOG_REASONS),
  committed: oneOf(['possible']),
  where: oneOf(['body', 'headers', 'stream']),
  closure: oneOf(['acknowledged', 'expired', 'unacknowledged']),
  calls: count,
  parts: count,
  sent: count,
  firstMs: amount,
  lastMs: amount,
  late: flag,
  outage: flag,
  abandoned: flag,
  headers: (value: unknown) => typeof value === 'string' && value.split(',').every((label) => HEADER_FAMILIES.includes(label)),
  count,
  port: count,
  nodes: count,
  // The ids of the view keys (operator configuration, public in every view token), never a key.
  viewKeys: like(/^[A-Za-z0-9_-]{1,16}(,[A-Za-z0-9_-]{1,16}){0,15}$/),
  graceMs: amount,
  delayMs: amount,
  store: oneOf(KINDS),
  skewMs: signedAmount,
  skewLowMs: signedAmount,
  skewHighMs: signedAmount,
  marginMs: amount,
  roundTripMs: amount,
  attempt: count,
  retryMs: amount,
  env: oneOf(ENVS),
  sessions: oneOf(KINDS),
  rateLimiter: oneOf(KINDS),
  revocations: oneOf(KINDS),
  identity: oneOf(['gateway-jwt']),
  build: like(/^[0-9a-f]{12}$/),
  provenance_level: oneOf(PROVENANCE_LEVEL_LABELS),
  // ADR-075: the level and id of a containment entry (the id joins a line to the audit row), how many entries a node
  // applies, how long a control list has been unreadable, which list, and the containment binding's kind. The
  // entry's level is the field `control` (Amendment 3, A3.6): no field is named `level`, which is a line's severity.
  control: oneOf(['read-only', 'event', 'view']),
  entry: like(/^c-[0-9a-f]{12}$/),
  active: count,
  staleMs: amount,
  list: oneOf(['revocations', 'containment']),
  containment: oneOf([...KINDS, 'none']),
} satisfies Record<string, Check>;

export type LogRecord = { [K in keyof typeof FIELDS]?: string | number | boolean | undefined };
export type Logger = (level: LogLevel, event: LogEvent, fields: LogRecord) => void;
export type SafeRecord = LogRecord & { dropped?: number };

/** The one filter: the keys come from FIELDS, never from `fields`; a value not of its field's kind is dropped (counted). */
export function safeRecord(fields: unknown): SafeRecord {
  const out: Record<string, unknown> = {};
  if (fields === null || typeof fields !== 'object') return out;
  let given = 0;
  try {
    given = Object.keys(fields).length;
  } catch {
    // a hostile object (a proxy): nothing of it is read
    return { dropped: 1 };
  }
  let kept = 0;
  for (const [key, check] of Object.entries(FIELDS) as [string, Check][]) {
    if (!Object.hasOwn(fields, key)) continue;
    let value: unknown;
    try {
      value = (fields as Record<string, unknown>)[key];
    } catch {
      continue;
    }
    if (value === undefined) {
      given -= 1;
      continue;
    }
    if (!check(value)) continue;
    out[key] = typeof value === 'number' && !Number.isInteger(value) ? Math.round(value * 1000) / 1000 : value;
    kept += 1;
  }
  if (given > kept) out['dropped'] = given - kept;
  return out as SafeRecord;
}
export const safeEvent = (event: unknown): LogEvent => ((LOG_EVENTS as readonly unknown[]).includes(event) ? (event as LogEvent) : 'luxel.log.invalid');
const safeLevel = (level: unknown): LogLevel => (level === 'info' || level === 'warn' ? level : 'error');

/** A logger an app supplied, given only what the allowlist lets through. */
export const safeLogger =
  (sink: Logger): Logger =>
  (level, event, fields) =>
    sink(safeLevel(level), safeEvent(event), safeRecord(fields));

/** One JSON line per entry: info on stdout, warn and error on stderr. */
export const jsonLogger: Logger = (level, event, fields) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), level: safeLevel(level), msg: safeEvent(event), ...safeRecord(fields) });
  if (safeLevel(level) === 'info') process.stdout.write(`${line}\n`);
  else process.stderr.write(`${line}\n`);
};

export const newRequestId = (): string => `r-${randomBytes(12).toString('hex')}`;
export const errorRef = (): string => `e-${randomBytes(8).toString('hex')}`;
/** What is logged of a failure: its own `code` (LUXEL-X000) or "uncoded", and a random reference; never its message. */
export function failureFields(failure: unknown): { error: string; ref: string } {
  let code: unknown;
  try {
    code = failure !== null && typeof failure === 'object' ? Object.getOwnPropertyDescriptor(failure, 'code')?.value : undefined;
  } catch {
    code = undefined;
  }
  return { error: LUXEL_CODES.includes(code as string) ? (code as string) : 'uncoded', ref: errorRef() };
}
/** A store or limiter kind as logged: a bundled one by name, anything else "custom". */
export const kindOf = (kind: unknown): string => (typeof kind === 'string' && KINDS.includes(kind) ? kind : 'custom');

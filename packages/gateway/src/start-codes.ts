// 0.2.0-beta.1 (B1): coded start-up refusals. What a failed start prints is a code, its fixed name, the parameters
// that pass their check and the code reference; never a message. Every parameter is a word of a CLOSED set the
// framework knows (a variable, binding, module or rule name; a framework code) or a count: never a value of the
// environment, of the configuration or of a build file (a view, surface or module key, a path), whatever its shape.
import { RUNTIME_MODULES } from '@luxel-framework/check';
import { errorRef, LUXEL_CODES } from './log.js';

/** Every start-up code and its fixed name (docs/guide/reference/start-up-codes.md). */
export const START_CODES = Object.freeze({
  // The environment.
  'LUXEL-S001': 'env-invalid',
  'LUXEL-S002': 'env-required-in-production',
  'LUXEL-S003': 'env-not-for-production',
  'LUXEL-S004': 'nodes-need-shared-binding',
  'LUXEL-S005': 'view-keys-invalid',
  'LUXEL-S006': 'dev-session-file-set',
  'LUXEL-S007': 'signing-key-in-host-env',
  // The configuration file (luxel.config.json).
  'LUXEL-S010': 'config-unreadable',
  'LUXEL-S011': 'config-invalid',
  'LUXEL-S018': 'routes-invalid',
  // The support matrix of gateway identity (docs/guide/support-matrix.md; the same codes as `luxel build`).
  'LUXEL-M001': 'streamed-pages-need-stage-S1-B',
  'LUXEL-M002': 'session-backend-needs-stage-S1-C',
  // The build's files.
  'LUXEL-S020': 'runtime-invalid',
  'LUXEL-S021': 'runtime-module-changed',
  'LUXEL-S022': 'build-invalid',
  // The bindings, handlers and views.
  'LUXEL-S030': 'bindings-invalid',
  'LUXEL-S034': 'view-undeclared',
  'LUXEL-S035': 'view-public-mismatch',
  'LUXEL-S036': 'variant-template-missing',
  'LUXEL-S037': 'surface-binding-missing',
  'LUXEL-S038': 'surface-contract-missing',
  'LUXEL-S039': 'session-resolver-missing',
  'LUXEL-S040': 'logout-needs-session-store',
  'LUXEL-S041': 'static-view-not-public',
  'LUXEL-S042': 'static-view-no-adapter',
  'LUXEL-S043': 'static-page-failed',
  'LUXEL-S047': 'event-store-no-lock-scope',
  'LUXEL-S048': 'write-without-lock-scope',
  // Gateway identity (identity.mode "gateway-jwt", ADR-065).
  'LUXEL-S050': 'identity-event-store-no-before-commit',
  'LUXEL-S051': 'identity-needs-binding',
  'LUXEL-S052': 'identity-forbidden-binding',
  'LUXEL-S053': 'identity-adapter-unchecked',
  'LUXEL-S054': 'identity-store-operation-missing',
  'LUXEL-S055': 'identity-setup-failed',
  'LUXEL-S056': 'surface-contract-sign-in',
  'LUXEL-S057': 'identity-event-store-no-rollback',
  // Provenance and revocation (ADR-048).
  'LUXEL-S060': 'provenance-signature',
  'LUXEL-S061': 'provenance-build-files',
  'LUXEL-S062': 'provenance-dependencies',
  'LUXEL-S063': 'provenance-served-files',
  'LUXEL-S064': 'build-revoked',
  'LUXEL-S065': 'provenance-start-environment',
  // Graded containment (ADR-075 A1.4): in production the host's own connection can write the containment list
  // (or the list cannot say whether it can).
  'LUXEL-S066': 'containment-writable',
  // ADR-075 A3.2: the bindings export a containment list whose storage does not exist. The name gives the command
  // (`luxel contain --init`), since a failed start prints a code and its name and nothing else.
  'LUXEL-S067': 'containment-tables-missing-run-luxel-contain-init',
  // Anything else.
  'LUXEL-S070': 'listen-failed',
  'LUXEL-S099': 'start-failed',
} as const);
export type StartCode = keyof typeof START_CODES;

export const START_CODES_DOC = 'docs/guide/reference/start-up-codes.md';

const oneOf = (words: readonly string[]) => (value: unknown) => typeof value === 'string' && words.includes(value);

/** The framework's environment variables a refusal may name. */
export const START_VARIABLES = Object.freeze([
  'LUXEL_ENV', 'LUXEL_STREAM', 'LUXEL_CSS', 'LUXEL_BOOT_PRELOAD', 'LUXEL_GATEWAY_LOG', 'LUXEL_ACCESS_LOG', 'LUXEL_VIEW_TOKEN_TTL_MS', 'LUXEL_NODES',
  'LUXEL_SHUTDOWN_GRACE_MS', 'LUXEL_SHUTDOWN_DELAY_MS', 'LUXEL_REVOCATION_POLL_MS', 'LUXEL_REVOKED_BUILDS', 'LUXEL_PROVENANCE_KEYS', 'LUXEL_TRUST_PROXY',
  'LUXEL_HOSTS', 'LUXEL_VIEW_KEYS', 'LUXEL_SERVER_TIMING', 'LUXEL_OPEN_DELIVERY_MS', 'LUXEL_OPEN_CLOCK_MARGIN_MS', 'LUXEL_OPEN_CONFIRM_MS',
  // 0.3.0 (ADR-072): the limits of a read's answer in parts.
  'LUXEL_PARTS', 'LUXEL_PARTS_MAX', 'LUXEL_PART_MS', 'LUXEL_PARTS_TOTAL_MS',
  // 0.6.0 (ADR-075 A1.3, A2.1): how long a node serves writes on a control list it cannot read.
  'LUXEL_CONTROL_STALE_MAX_MS',
]);
const BINDINGS = [
  'sessionStore', 'rateLimiter', 'loadRateLimiter', 'publicRateLimiter', 'anonymousRateLimiter', 'sessionStartLimiter',
  'surfaceStore', 'replayGuard', 'revocations', 'containment', 'eventStore', 'identityPrincipal', 'resolveSession', 'startSession', 'views',
];

/** Every parameter a refusal may print, and the closed set (or count) its value must belong to. */
const PARAMS = {
  var: oneOf(START_VARIABLES),
  binding: oneOf(BINDINGS),
  // Only the framework's own module names; any other key of a runtime manifest is omitted.
  module: oneOf(RUNTIME_MODULES),
  store: oneOf(['memory', 'postgres', 'delegated', 'bindings', 'custom']),
  operation: oneOf(['resolveLocked']),
  reason: oneOf(['unreadable', 'not-json', 'address-in-use', 'access', 'bad-port', 'other', 'ancestor', 'entry-type', 'git', 'symlink', 'filename', 'pnp', 'writable-tree', 'writable-resolution-path', 'global-resolution', 'exec-argv', 'node-options', 'node-environment', 'npmrc', 'npm-node-options', 'provenance-level', 'sigusr1']),
  // Where gateway-jwt streaming is asked for (LUXEL-M001): the app, a view, LUXEL_STREAM=1, joined by dashes.
  source: oneOf(['app', 'view', 'env', 'app-view', 'app-env', 'view-env', 'app-view-env']),
  kind: oneOf(['shape', 'parameter', 'path', 'reserved', 'collision', 'unknown-view', 'variants', 'home']),
  // A framework code: one a failure may carry (log.ts), or the `luxel check` code of a route problem.
  cause: oneOf([...LUXEL_CODES, 'LUXEL-E024', 'LUXEL-E064', 'LUXEL-E065']),
  // The reference of a failure, as log.ts makes it (random, never from input).
  ref: (value: unknown) => typeof value === 'string' && /^e-[0-9a-f]{16}$/.test(value),
  count: (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0,
} as const;
export type StartParam = keyof typeof PARAMS;
export type StartParams = { readonly [K in StartParam]?: string | number | undefined };

export interface StartRefusal {
  readonly code: StartCode;
  readonly params: StartParams;
}

const checkedParams = new WeakSet<StartParams>();

/** The parameters whose name is known and whose value passes its check; anything else is dropped. */
export function safeParams(params: StartParams): StartParams {
  if (checkedParams.has(params)) return params;
  const out: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(params ?? {})) {
    const check = Object.hasOwn(PARAMS, name) ? PARAMS[name as StartParam] : undefined;
    // A matching string can still encode an input. Only the framework generates the displayed reference.
    if (check?.(value)) out[name] = name === 'ref' ? errorRef() : value as string | number;
  }
  const checked = Object.freeze(out);
  checkedParams.add(checked);
  return checked;
}

export const isStartCode = (value: unknown): value is StartCode => typeof value === 'string' && Object.hasOwn(START_CODES, value);

/** "LUXEL-S002 (env-required-in-production) var=LUXEL_HOSTS". */
export function formatRefusal(refusal: StartRefusal): string {
  const { code, params } = refusal;
  const safeCode = isStartCode(code) ? code : 'LUXEL-S099';
  const fields = Object.entries(safeParams(params)).map(([name, value]) => `${name}=${value}`);
  return [`${safeCode} (${START_CODES[safeCode]})`, ...fields].join(' ');
}

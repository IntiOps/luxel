// Small protocol facts shared by the reference validators (validate.ts) and the wire (wire.ts),
// kept apart so a client bundle that decodes the wire does not pull in the schema toolkit.
import { FORBIDDEN_KEYS, MAX_MESSAGE_BYTES } from './grammar.js';
import type { Result } from './schema.js';

/** {0}…{9}: a message template's placeholders must be dense from 0 (each argument used). */
export function placeholderCount(form: string): number | null {
  const used = [...form.matchAll(/\{(\d)\}/g)].map((m) => Number(m[1]));
  const count = used.length === 0 ? 0 : Math.max(...used) + 1;
  for (let i = 0; i < count; i += 1) if (!used.includes(i)) return null;
  return count;
}

export const ERROR_CODES = [
  'STATE_CONFLICT',
  'TOKEN_EXPIRED',
  'TOKEN_INVALID',
  'INCOMPATIBLE',
  'VALIDATION',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'RATE_LIMITED',
  'PAYLOAD_TOO_LARGE',
  'INSUFFICIENT_FUNDS',
  'IDEMPOTENCY_MISMATCH',
  'NOT_FOUND',
  'INTERNAL',
] as const;

/** The recovery each code demands is part of the protocol (VSA-0001 §7). */
export function errorRecoveryProblem(code: string, recovery: string, hasRetryAfter: boolean): string | null {
  const required: Partial<Record<string, string>> = { STATE_CONFLICT: 'refresh', TOKEN_EXPIRED: 'refresh', INCOMPATIBLE: 'full-sync', RATE_LIMITED: 'retry' };
  const expected = required[code];
  if (expected && recovery !== expected) return `must be "${expected}" for ${code}`;
  if (code === 'RATE_LIMITED' && !hasRetryAfter) return 'needs retryAfterMs';
  return null;
}

/**
 * JSON.parse reviver (Sprint 7, SEC-S7): refuses `__proto__`, `constructor` and `prototype` as a
 * key at any depth, and turns every object into one without a prototype, so nothing parsed can
 * reach Object.prototype through a later merge or lookup.
 */
export function revive(key: string, value: unknown): unknown {
  if (FORBIDDEN_KEYS.has(key)) throw new SyntaxError(globalThis.__LUXEL_TERSE__ ? '' : 'forbidden key');
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.assign(Object.create(null), value) : value;
}

/** Size-checks and parses JSON received as text (before any grammar check). */
export function parseJson(raw: string): Result<unknown> {
  if (new TextEncoder().encode(raw).length > MAX_MESSAGE_BYTES) {
    return { ok: false, errors: [{ path: '$', message: globalThis.__LUXEL_TERSE__ ? '' : `larger than ${MAX_MESSAGE_BYTES} bytes` }] };
  }
  try {
    return { ok: true, value: JSON.parse(raw, revive) as unknown };
  } catch (error) {
    if (globalThis.__LUXEL_TERSE__) return { ok: false, errors: [{ path: '$', message: '' }] };
    const { message } = error as Error;
    return { ok: false, errors: [{ path: '$', message: message === 'forbidden key' ? message : 'not valid JSON' }] };
  }
}


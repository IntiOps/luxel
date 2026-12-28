// 0.2.0 (P0.2 guard, ADR docs/decisions/2026-12-07-stale-view-guard.md): the protocol's error codes, with the additive
// code STALE_VIEW. Owner decision D3: no PROTOCOL_VERSION change; the runtime accepts any code of the grammar
// `[A-Z_]{1,32}` and follows only the recovery word.
//
// Why a file of its own: codes.ts is part of the shipped core module's sources, and the minifier's identifier choice
// depends on the text of every source file it reads, so ANY edit to codes.ts (even one string in an array the core
// never uses) changes the core's bytes and its hash (measured on 2026-12-07: luxel-core.c8fc979f4925.js became
// luxel-core.14e1b0bbf8cc.js). The core must stay byte-identical, so the full list lives here, outside the core's
// sources, and the package index exports it in place of codes.ts's list.
import { ERROR_CODES as BASE_CODES, errorRecoveryProblem as baseRecoveryProblem } from './codes.js';
import type { ErrorCode } from './messages.js';

/** Every error code of the protocol (VSA-0001 §7). STALE_VIEW (0.2.0): the action's tab no longer shows the current view; recovery "none". */
// 0.6.0 (ADR-075, A1.2 and A2.2): CONTAINED, the refusal of an action an operator has contained. Additive, here and not
// in codes.ts for the reason above; no PROTOCOL_VERSION change (the runtime modules keep their hashes: ADR-075 A2.7).
export const ERROR_CODES = [...BASE_CODES, 'STALE_VIEW', 'CONTAINED'] as const satisfies readonly ErrorCode[];

export const isErrorCode = (code: string): code is ErrorCode => (ERROR_CODES as readonly string[]).includes(code);

export function errorRecoveryProblem(code: string, recovery: string, hasRetryAfter: boolean): string | null {
  if (code === 'STALE_VIEW' && recovery !== 'none') return 'must be "none" for STALE_VIEW';
  // The person's next identical send carries the same event id; nothing retries by itself, and no time is promised.
  if (code === 'CONTAINED' && recovery !== 'retry') return 'must be "retry" for CONTAINED';
  return baseRecoveryProblem(code, recovery, hasRetryAfter);
}

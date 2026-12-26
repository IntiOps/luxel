// ADR-072 (0.3.0, VSA 0.9.1): the late parts of a read's answer. What an adapter hands over is read like every
// other part of its answer (own data properties, no accessor invoked), each part is bounded in time, and what a
// settled part may contain is closed: `set` ops on the zones the part named, nothing else.
import { isPromise } from 'node:util/types';
import type { SourceOp } from '@luxel-framework/protocol';
import { ownEventValue, snapshotEventArray, snapshotEventData } from '@luxel-framework/server';

/** One late part as an adapter gives it: the zones it fills, and their ops once its value settles. */
export interface LatePart {
  zones: string[];
  ops: Promise<unknown>;
}

/** The limits of an answer in parts (ADR-072 decision 8). */
export interface PartLimits {
  /** Most late parts in one answer. */
  max: number;
  /** Most time one part may take, from the first line (ms). */
  partMs: number;
  /** Most time from the first line to the last (ms). */
  totalMs: number;
  /** False: the transport is off; the gateway waits for every part and sends one whole answer. */
  stream: boolean;
}
export const DEFAULT_PART_LIMITS: PartLimits = Object.freeze({ max: 8, partMs: 10_000, totalMs: 12_000, stream: true });
/** No adapter may hand over more parts than this, whatever the configuration says. */
const HARD_MAX_PARTS = 64;

/** What admission needs of a rate limiter: its `take` (support.ts `RateLimiter`). */
export interface PartsTokenSource {
  take(key: string): { ok: boolean } | Promise<{ ok: boolean }>;
}

/**
 * ADR-072 admission (0.3.1, owner decision 2026-12-22): whether a read's answer may leave in parts. It takes
 * one token per pending value from `key`, one at a time, and stops at the first that is missing. The caller
 * gives a key of its own for parts (`p:<session binding>`), never the key that admits requests, so admission
 * can only make an answer whole: it never costs a request its token. False means "answer whole", never
 * "refuse". Tokens taken before the missing one stay taken (the contract has no way to give them back). A
 * limiter that fails here counts as tokens that are missing.
 */
export async function admitParts(limiter: PartsTokenSource, key: string, pending: number): Promise<boolean> {
  try {
    for (let taken = 0; taken < pending; taken += 1) if (!(await limiter.take(key)).ok) return false;
    return true;
  } catch {
    return false;
  }
}

export function partLimits(given: { [K in keyof PartLimits]?: PartLimits[K] | undefined } | undefined): PartLimits {
  const limits = { ...DEFAULT_PART_LIMITS, ...Object.fromEntries(Object.entries(given ?? {}).filter(([, value]) => value !== undefined)) } as PartLimits;
  const whole = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
  if (!whole(limits.max, 1, HARD_MAX_PARTS) || !whole(limits.partMs, 1, 600_000) || !whole(limits.totalMs, 1, 600_000) || limits.totalMs < limits.partMs || typeof limits.stream !== 'boolean') {
    throw new Error('gateway: invalid parts limits (max 1..64; partMs and totalMs 1..600000 ms; totalMs >= partMs)');
  }
  return limits;
}

/** The intrinsic `then`: a property named `then` on an adapter's promise is never read. */
const promiseThen = Promise.prototype.then as <T, R>(this: Promise<T>, onFulfilled?: ((value: T) => R) | null, onRejected?: ((reason: unknown) => R) | null) => Promise<R>;

/** The `late` field of an adapter's answer, copied without invoking anything of it. Undefined: none. */
export function snapshotLate(source: unknown): LatePart[] | undefined {
  if (source === undefined) return undefined;
  const seen = new Set<string>();
  const parts = snapshotEventArray(source, HARD_MAX_PARTS, (entry): LatePart => {
    const ops = ownEventValue(entry, 'ops');
    if (!isPromise(ops)) throw new Error('invalid event answer: a late part without a pending value');
    // Handled here, once and for all: a part that fails after nobody waits for it never ends the process.
    promiseThen.call(ops, undefined, () => undefined);
    const zones = snapshotEventArray(ownEventValue(entry, 'zones'), 256, (zone) => {
      if (typeof zone !== 'string' || !zone || zone.length > 128 || seen.has(zone)) throw new Error('invalid event answer: invalid late zone');
      seen.add(zone);
      return zone;
    });
    if (!zones.length) throw new Error('invalid event answer: a late part without zones');
    return { __proto__: null, zones, ops } as unknown as LatePart;
  });
  return parts.length ? parts : undefined;
}

/** The zone kinds whose value may be pending (ADR-072 decision 1): a text, an amount, a collection. */
export const mayBePending = (kind: string): boolean => kind === 'text' || kind === 'money' || kind === 'collection';

/**
 * What the first line carries for a zone whose value is pending: one `set` (the wire allows one op per zone) that
 * marks it `processing` and empties it, so the page shows no value the server did not send for this state.
 */
export const pendingOp = (zoneId: string, kind: string): SourceOp => ({ op: 'set', zoneId, state: kind === 'collection' ? { status: 'processing', items: [] } : { status: 'processing', text: '' } });

/**
 * The ops of a settled part: one `set` per zone the part named, as the adapter gave it, with the status `idle`
 * (the zone is no longer pending). Anything but a `set` on one of those zones, a zone set twice, or a state that
 * names a status of its own, is refused.
 */
export function settledOps(value: unknown, zones: readonly string[]): SourceOp[] {
  const ops = snapshotEventData(value);
  // Every zone the part named gets its value: none stays pending.
  if (!Array.isArray(ops) || ops.length !== zones.length) throw new Error('invalid late part');
  const left = new Set(zones);
  for (const op of ops) {
    const zoneId = ownEventValue(op, 'zoneId');
    if (ownEventValue(op, 'op') !== 'set' || typeof zoneId !== 'string' || !left.delete(zoneId)) throw new Error('invalid late part');
    const state = ownEventValue(op, 'state');
    // A part fills a zone; it never leaves one pending again.
    if (typeof state !== 'object' || state === null || ownEventValue(state, 'status') !== undefined) throw new Error('invalid late part');
  }
  return (ops as Extract<SourceOp, { op: 'set' }>[]).map((op): SourceOp => ({ op: 'set', zoneId: op.zoneId, state: { ...op.state, status: 'idle' } }));
}

export type PartOutcome = { ok: true; ops: SourceOp[] } | { ok: false; why: 'failed' | 'limit' };
export interface TrackedPart {
  zones: readonly string[];
  /** Never rejects. */
  settled: Promise<{ part: TrackedPart; outcome: PartOutcome }>;
}

/**
 * Each part with its own time limit, counted from now (the moment the first line is decided). A failure, an
 * invalid value and a limit are values, never rejections. `stop` clears the timers of parts nobody waits for.
 */
export function trackParts(parts: readonly LatePart[], partMs: number): { tracked: TrackedPart[]; stop: () => void } {
  const timers: ReturnType<typeof setTimeout>[] = [];
  const tracked = parts.map((part) => {
    const entry = { zones: part.zones } as unknown as TrackedPart;
    const limit = new Promise<PartOutcome>((resolve) => {
      const timer = setTimeout(() => resolve({ ok: false, why: 'limit' }), partMs);
      timer.unref?.();
      timers.push(timer);
    });
    const work = promiseThen.call(part.ops,
      (value): PartOutcome => {
        try {
          return { ok: true, ops: settledOps(value, part.zones) };
        } catch {
          return { ok: false, why: 'failed' };
        }
      },
      (): PartOutcome => ({ ok: false, why: 'failed' }),
    ) as Promise<PartOutcome>;
    entry.settled = Promise.race([work, limit]).then((outcome) => ({ part: entry, outcome }));
    return entry;
  });
  return {
    tracked,
    stop: () => {
      for (const timer of timers) clearTimeout(timer);
    },
  };
}

/**
 * ADR-073 amendment A1: whether these modules together fit a page's JavaScript budget (`jsBudgetKiB`, Brotli).
 * Without a budget: yes. With one, a module whose size is not known (it is not in the app, or its description
 * has no `brotli`) has no known room: the answer is no, and the page is answered whole.
 */
export function modulesFitBudget(modules: ReadonlyMap<string, { readonly brotli?: number }>, names: Iterable<string>, budgetKiB: number | undefined): boolean {
  if (budgetKiB === undefined) return true;
  let total = 0;
  for (const name of names) {
    const size = modules.get(name)?.brotli;
    if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return false;
    total += size;
  }
  return total <= budgetKiB * 1024;
}

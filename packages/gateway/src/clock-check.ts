/**
 * Sprint 12.6 (E4, the clock margin; docs/guide/production.md#clock-margin): this host's clock against the session
 * store's reference clock (`SessionStore.now`).
 *
 * One sample is a call to the reference clock. The reference was read at some moment of the call, so the host's clock
 * at that moment lies between the host's readings at the send and at the answer. The elapsed time of the call is
 * measured on the monotonic clock as well: when the host's wall clock stepped during the call, the two disagree and
 * the bounds widen to cover both readings (a step is never an allowance for skew). The skew (the reference minus the
 * host) therefore lies in an interval, kept at full precision (round 1, finding 3: nothing is rounded before it is
 * judged). Each sample is judged on its own: samples are never intersected, since the host's clock may have stepped
 * between two calls, and two straddling samples taken across a step could intersect within the margin.
 *
 * An interval wholly inside [-margin, +margin] is WITHIN; wholly outside it, BEYOND; anything else, a failed call, a
 * call that does not answer within `readTimeoutMs` or an answer that is not a time is UNMEASURED (round 1, finding 1
 * and 2): readiness fails then too, and the measurement is retried until it decides. A call that answered after its
 * timeout is still judged on its own (a late answer far beyond the margin is a skew). WITHIN and BEYOND are final.
 */

import type { Logger } from './log.js';

/** One call to the reference clock: the host's wall clock at the send and at the answer, the monotonic time between. */
export interface ClockSample {
  sentWall: number;
  receivedWall: number;
  elapsedMs: number;
  reference: number;
}

/** Where the skew (the reference minus this host, ms) can be. */
export interface SkewBounds {
  low: number;
  high: number;
}

export type SkewVerdict = 'within' | 'beyond' | 'undecided';

/** The skew interval of one sample, at full precision. */
export function skewBounds(sample: ClockSample): SkewBounds {
  const elapsed = Math.max(0, sample.elapsedMs);
  // The host's clock when the reference was read: between the send and the answer. If the wall clock stepped during
  // the call, the wall-clock span and the monotonic span differ; both readings are covered.
  const hostLow = Math.min(sample.sentWall, sample.receivedWall - elapsed);
  const hostHigh = Math.max(sample.receivedWall, sample.sentWall + elapsed);
  return { low: sample.reference - hostHigh, high: sample.reference - hostLow };
}

/** WITHIN when the whole interval is inside [-margin, +margin], BEYOND when wholly outside, otherwise undecided. */
export function judgeSkew(bounds: SkewBounds, marginMs: number): SkewVerdict {
  if (bounds.low >= -marginMs && bounds.high <= marginMs) return 'within';
  if (bounds.low > marginMs || bounds.high < -marginMs) return 'beyond';
  return 'undecided';
}

export type ClockState = 'measuring' | 'ok' | 'skew' | 'unmeasured';

export interface ClockCheck {
  /** `ok` (within the margin), `skew` (beyond it), or `measuring` / `unmeasured` (not decided: not ready either). */
  readonly state: ClockState;
  /** Settles when the first round decided or `startWaitMs` passed, whichever is first. */
  readonly started: Promise<void>;
  /** Stops retrying (the host closes); later answers are ignored. */
  stop(): void;
}

export interface ClockCheckOptions {
  /** The reference clock: epoch ms. */
  read: () => unknown;
  marginMs: number;
  /** The store's kind, for the log lines. */
  store: string;
  log: Logger;
  wall?: () => number;
  mono?: () => number;
  readTimeoutMs?: number;
  startWaitMs?: number;
  /** The waits between rounds while undecided; the last repeats. */
  retryMs?: readonly number[];
  /** Samples per round. */
  samples?: number;
}

/** A sample as the reference clock answered it (its answer not yet checked to be a time). */
type RawSample = Omit<ClockSample, 'reference'> & { reference: unknown };
const FAILED: unique symbol = Symbol('failed');
const LATE: unique symbol = Symbol('late');
const round3 = (ms: number) => Math.round(ms * 1000) / 1000;

export function startClockCheck(options: ClockCheckOptions): ClockCheck {
  const { read, marginMs, store, log } = options;
  const wall = options.wall ?? (() => Date.now());
  const mono = options.mono ?? (() => performance.now());
  const readTimeoutMs = options.readTimeoutMs ?? 3_000;
  const startWaitMs = options.startWaitMs ?? readTimeoutMs;
  const retryMs = options.retryMs?.length ? options.retryMs : [1_000, 2_000, 5_000, 10_000, 30_000];
  const samples = Math.max(1, options.samples ?? 3);
  let state: ClockState = 'measuring';
  let stopped = false;
  let failures = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  /** A call that timed out and has not answered yet: no new call starts until it settles (one stuck call at most). */
  let outstanding: Promise<unknown> | undefined;
  const decided = () => stopped || state === 'ok' || state === 'skew';
  const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

  const conclude = (verdict: 'within' | 'beyond', bounds: SkewBounds, sample: ClockSample) => {
    if (decided()) return;
    clearTimeout(retry);
    const fields = { store, skewMs: round3((bounds.low + bounds.high) / 2), skewLowMs: round3(bounds.low), skewHighMs: round3(bounds.high), marginMs, roundTripMs: round3(sample.elapsedMs) };
    if (verdict === 'within') {
      if (state === 'unmeasured') log('info', 'luxel.clock.measured', fields);
      state = 'ok';
      return;
    }
    state = 'skew';
    log('warn', 'luxel.clock.skew', {
      code: 'LUXEL-C001',
      ...fields,
      reason: 'clock-skew',
    });
  };

  const undecided = (reason: string) => {
    if (decided()) return;
    state = 'unmeasured';
    failures += 1;
    const waitMs = retryMs[Math.min(failures, retryMs.length) - 1] as number;
    log('warn', 'luxel.clock.unmeasured', { code: 'LUXEL-C002', store, marginMs, attempt: failures, retryMs: waitMs, reason });
    retry = setTimeout(() => {
      // A call still hanging is waited for rather than joined by another (a stuck backend is not handed a call per retry).
      if (outstanding) void outstanding.then(() => void round());
      else void round();
    }, waitMs);
    retry.unref?.();
  };

  /** One call: resolves to the sample, or rejects with what the reference clock threw. */
  const take = (): Promise<RawSample> => {
    const sentWall = wall();
    const start = mono();
    return Promise.resolve()
      .then(read)
      .then((reference) => ({ sentWall, receivedWall: wall(), elapsedMs: mono() - start, reference }));
  };

  const round = async (): Promise<void> => {
    let reason = '';
    for (let i = 0; i < samples; i += 1) {
      if (decided()) return;
      const pending = take();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const outcome = await Promise.race([
        pending.then(
          (sample): RawSample | typeof FAILED => sample,
          (): typeof FAILED => FAILED,
        ),
        new Promise<typeof LATE>((done) => {
          timer = setTimeout(() => done(LATE), readTimeoutMs);
        }),
      ]);
      clearTimeout(timer);
      if (decided()) return;
      if (outcome === LATE) {
        // Still judged on its own when it answers (round 1, finding 2): a late answer far beyond the margin is a skew.
        const late = pending.then(
          (sample) => {
            if (!isTime(sample.reference)) return;
            const answered = sample as ClockSample;
            const lateBounds = skewBounds(answered);
            const verdict = judgeSkew(lateBounds, marginMs);
            if (verdict !== 'undecided') conclude(verdict, lateBounds, answered);
          },
          () => {},
        );
        outstanding = late.finally(() => {
          outstanding = undefined;
        });
        reason = 'clock-timeout';
        break;
      }
      // The error itself is not logged (a backend's message is not ours to print); only what happened.
      if (outcome === FAILED) {
        reason = 'clock-failed';
        break;
      }
      if (!isTime(outcome.reference)) {
        reason = 'clock-invalid';
        break;
      }
      const sample = outcome as ClockSample;
      const bounds = skewBounds(sample);
      const verdict = judgeSkew(bounds, marginMs);
      if (verdict !== 'undecided') {
        conclude(verdict, bounds, sample);
        return;
      }
      reason = 'clock-undecided';
    }
    undecided(reason);
  };

  const first = round();
  const started = new Promise<void>((done) => {
    const wait = setTimeout(done, startWaitMs);
    void first.finally(() => {
      clearTimeout(wait);
      done();
    });
  });

  return {
    get state() {
      return state;
    },
    started,
    stop() {
      stopped = true;
      clearTimeout(retry);
    },
  };
}

/*
 * ADR-065 §24 (M-OPEN): the one path that opens a session for a request under gateway identity.
 *
 * One critical section with two exits. It starts when the id and its deadline are chosen (before the store is
 * called) and ends when the session is CONFIRMED (the store's `confirm` removed the deadline) or CLOSED (the store's
 * `abandon`, awaited until the store acknowledges it or the deadline has passed). The session is opened
 * PROVISIONAL: the store ends it by itself at the deadline, and no request but the one that opened it can resolve
 * it. So ending is what happens by default, whatever becomes of the request (a refusal, a throw, a lost answer, a
 * client that left, a host that stopped); keeping the session takes the confirmation.
 *
 * S1u (the owner's boundary, ADR-065 §13; decision set 7 of 2026-12-04): the confirmation and the check after it
 * happen BEFORE any byte of the response is written, and after the head there are no store calls. Nothing of the
 * response (no head, no cookie) is written until the confirmation has settled and the request's credential and
 * session were checked once more after it; that check is the last one. So the id of a session is known to nobody
 * but its request until the response that delivers it is written, and a refusal found at any moment before that is
 * the response, whole (401 or 503, without cookie), with the session closed first.
 *
 * `end` is the undo in ANY state (the response gate's finalizer): a session whose confirmation was asked and whose
 * request is then refused is closed again with the store's `abandon`, RETRIED WITHIN A BOUND: until the store
 * acknowledges it or the deadline of the open (plus the clock margin) has passed, the same bound as for an open
 * whose confirmation was never asked. The refusal is written after that, acknowledged or not. A session that was
 * confirmed and whose close the store never acknowledged is a CONFIRMED ORPHAN: it stays in the store until it
 * expires, its id was delivered to nobody (no response, no log line), and it is reported once (`<label>.orphan`).
 */
import { newSessionId } from './session-store.js';
import type { Logger } from './log.js';
import { protectSession } from './support.js';

/** How long a provisional session lives without its confirmation (the host's clock). */
export const DEFAULT_DELIVERY_LIFETIME_MS = 30_000;
/**
 * How far the clocks that judge a deadline may differ: the hosts of one deployment and, for a delegated store, its
 * backend. A close that is not acknowledged waits until the deadline plus this margin.
 */
export const DEFAULT_CLOCK_MARGIN_MS = 5_000;
/**
 * S1u: how long the response of a request waits for the confirmation of the session opened for it. A confirmation
 * that has not settled by then is not waited for any longer: the request is refused (the generic 503) and the
 * session is ended.
 */
export const DEFAULT_CONFIRM_WAIT_MS = 5_000;

/**
 * What the response gate learns from the confirmation of a session (S1u). `confirmed`: the store answered that the
 * session is live with its deadline removed. `gone`: the store answered that it is not (and no earlier call's
 * outcome is unknown). `unknown`: anything else (a call that failed, an answer that is neither, no answer within
 * the bound): the store may have applied the confirmation, so only an acknowledged `abandon` ends that session.
 */
export type SessionConfirmation = 'confirmed' | 'gone' | 'unknown';

export interface SessionOpen {
  /** The id chosen for the session before the store was called. */
  readonly id: string;
  /** When the provisional session ends by itself (epoch ms). */
  readonly deadline: number;
  /** How far the clocks that judge that deadline may differ (the opener's clock margin, ms). */
  readonly marginMs: number;
  /**
   * `held` until the response gate asks for the confirmation; `confirming` while the store is asked; `confirmed`
   * once the store answered, within the bound, that it confirmed the session; `closed` once it is being ended.
   */
  readonly state: 'held' | 'confirming' | 'confirmed' | 'closed';
  /** Another id the store answered with (a store that ignores the id it is given): closed with the chosen one. */
  alsoClose(id: string): void;
  /**
   * Exit 1 (S1u), asked by the response gate BEFORE anything of the response leaves: the store's `confirm`,
   * awaited until it settles or the bound (`confirmWaitMs`) has passed. The first call is made in the turn of this
   * call (the caller has just asked the request's credential); a call that failed is asked again (a confirmation
   * can be repeated), and `holds` is asked before every retry: no retry is made when it answers false (an outage
   * observed meanwhile: nothing is confirmed during one). Never rejects. Resolves `confirmed` only when the store
   * answered so within the bound and the session was not being ended meanwhile; the caller then checks the request
   * once more and writes the response. Any other answer: the caller refuses the request and awaits `end` before it
   * writes the refusal. An answer that is neither true nor false is `unknown` (it may have been applied).
   */
  confirm(holds?: () => boolean): Promise<SessionConfirmation>;
  /**
   * Exit 2: the store's `abandon`, retried until it is acknowledged or the deadline (plus the clock margin) has
   * passed, whichever comes first; a call that never answers does not extend the wait. Never rejects. Whoever
   * writes a response for the request awaits it first. A second call returns the same promise; once the
   * confirmation was asked it does nothing (`asked`): only `end` undoes a session then.
   */
  close(reason: string): Promise<SessionClosure | 'asked'>;
  /**
   * The undo in any state (the response gate's finalizer). `held`: the same as `close`. `closed`: the closure
   * already under way. `confirming` or `confirmed` (the request was refused after the confirmation was asked, or
   * its client left before anything was written): the store's `abandon`, retried within the same bound: until the
   * store acknowledges it or the deadline (plus the clock margin) has passed. No confirmation is sent once this was
   * called, and one that lands after an acknowledged abandon finds the session abandoned. Never rejects. Whoever
   * writes the refusal awaits it first, and writes it whatever the outcome: `acknowledged` (the session is not
   * live), `expired` (not acknowledged, and the session ended by itself at its deadline: its confirmation was never
   * asked, or the store answered that it was gone) or `unacknowledged` (not acknowledged, and the session may be
   * confirmed: a confirmed orphan, reported with `<label>.orphan`; its id was delivered to nobody).
   */
  end(reason: string): Promise<SessionClosure>;
}

/** How the close of a session opened for a request ended (see `SessionOpen.end`). */
export type SessionClosure = 'acknowledged' | 'expired' | 'unacknowledged';

export interface SessionOpenHooks {
  /** The store's `abandon` for an id. */
  abandon: (id: string) => Promise<unknown>;
  /**
   * The store's `confirm` for an id: true (live, its deadline removed) or false (gone). Anything else, and a
   * rejection, is an outcome that is not known.
   */
  confirm: (id: string) => Promise<boolean>;
}

export interface SessionOpenerOptions {
  now?: () => number;
  /** Default 30 s. */
  lifetimeMs?: number;
  /** Default 5 s. */
  marginMs?: number;
  log?: Logger;
  /** The log event prefix. */
  label?: 'luxel.session' | 'luxel.identity.session';
  /**
   * How long the undo of a session whose confirmation was asked waits for one `abandon` call before it starts the
   * next one (the first still counts if it answers): a call that never answers does not stop the retries, which
   * end at the deadline plus the clock margin. Default 10 s.
   */
  patienceMs?: number;
  /** S1u: how long a response waits for the confirmation to settle. Default 5 s. */
  confirmWaitMs?: number;
}

export interface SessionOpener {
  /** Starts the critical section: the id and the deadline, chosen before any store call. */
  begin(hooks: SessionOpenHooks, id?: string): SessionOpen;
  /**
   * Runs `section` (the store's open and the checks after it) inside the critical section. `register` receives the
   * open before the store is called (the request's ledger). An outcome with `ok: true` hands the open on, still
   * held, to whoever confirms or closes it (the response gate). Any other outcome, a throw or a rejection closes it
   * here, awaited, before the outcome (or the error) goes on.
   */
  run<T extends { ok: boolean }>(hooks: SessionOpenHooks, section: (open: SessionOpen) => Promise<T>, register?: (open: SessionOpen) => void): Promise<T>;
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
/** The clock may be injected (a test's): the deadline is polled, never scheduled once. */
const POLL_MS = 200;
const DEFAULT_PATIENCE_MS = 10_000;

export function createSessionOpener(options: SessionOpenerOptions = {}): SessionOpener {
  const now = options.now ?? Date.now;
  const lifetimeMs = options.lifetimeMs ?? DEFAULT_DELIVERY_LIFETIME_MS;
  const marginMs = options.marginMs ?? DEFAULT_CLOCK_MARGIN_MS;
  if (!Number.isSafeInteger(lifetimeMs) || lifetimeMs <= 0) throw new Error('session open: the delivery lifetime is a positive number of milliseconds');
  if (!Number.isSafeInteger(marginMs) || marginMs < 0) throw new Error('session open: the clock margin is a number of milliseconds, zero or more');
  const patienceMs = options.patienceMs ?? DEFAULT_PATIENCE_MS;
  if (!Number.isSafeInteger(patienceMs) || patienceMs <= 0) throw new Error('session open: the patience with one undo call is a positive number of milliseconds');
  const confirmWaitMs = options.confirmWaitMs ?? DEFAULT_CONFIRM_WAIT_MS;
  if (!Number.isSafeInteger(confirmWaitMs) || confirmWaitMs <= 0) throw new Error('session open: the wait for a confirmation is a positive number of milliseconds');
  const log: Logger = options.log ?? (() => {});
  const label: 'luxel.session' | 'luxel.identity.session' = options.label ?? 'luxel.session';

  const begin = (hooks: SessionOpenHooks, chosen?: string): SessionOpen => {
    const id = chosen ?? newSessionId();
    // Decision (a): protected before any store call.
    protectSession(id);
    const deadline = now() + lifetimeMs;
    const also: string[] = [];
    let state: SessionOpen['state'] = 'held';
    let closing: Promise<SessionClosure> | undefined;
    let asking: Promise<SessionConfirmation> | undefined;
    /**
     * What is KNOWN of the store's confirmation, for the undo. Only `gone` (the store answered that it did not
     * confirm the session, and no earlier confirmation call is unaccounted for) proves that the session is not
     * confirmed; a call that failed, has not answered or answered something else proves nothing (it may have been
     * applied, or may still land).
     */
    let confirmation: 'not-asked' | 'pending' | 'confirmed' | 'gone' | 'unknown' = 'not-asked';

    const closeNow = async (reason: string, asked: boolean): Promise<SessionClosure> => {
      // The owner's boundary (set 7, items 3 and 7): the close is retried within a bound, in every state: until the
      // store acknowledges it or the deadline plus the margin has passed. A held open is provisional and has ended
      // by itself by then; one whose confirmation was asked may be confirmed (unless the store answered that it was
      // gone): the answer of its request is written all the same, and the orphan is reported.
      const expired = () => now() >= deadline + marginMs;
      const acknowledged = new Set<string>();
      const left = () => [id, ...also].filter((target) => !acknowledged.has(target));
      let stop = false;
      const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
      /** Resolves once the deadline (plus the margin) has passed by the clock. */
      const expiry = new Promise<'expired'>((resolve) => {
        const tick = () => {
          if (stop || expired()) return resolve('expired');
          setTimeout(tick, Math.max(1, Math.min(POLL_MS, deadline + marginMs - now())));
        };
        tick();
      });
      /** One `abandon` call that has not answered in time does not hold the next one back (the first still counts). */
      const slow = () =>
        new Promise<'slow'>((resolve) => {
          setTimeout(() => resolve('slow'), patienceMs).unref();
        });
      const attempt = async (): Promise<'tried'> => {
        for (const target of left()) {
          try {
            await hooks.abandon(target);
            acknowledged.add(target);
          } catch {
            // Retried below.
          }
        }
        return 'tried';
      };
      try {
        for (let tries = 0; ; tries += 1) {
          // The call is made in this turn, whatever the clock says: at least one `abandon` is always sent.
          const outcome = await Promise.race([attempt(), expiry, ...(asked ? [slow()] : [])]);
          if (left().length === 0) {
            log('info', `${label}.undone`, { reason });
            return 'acknowledged';
          }
          if (outcome === 'expired' || expired()) break;
          // Said once, then every twentieth try: the response that waits is held meanwhile.
          if (asked && tries % 20 === 0) log('error', `${label}.undo`, { reason: 'undo-retried' });
          await Promise.race([pause(Math.min(25 * 2 ** Math.min(tries, 6), 1000)), expiry]);
          if (expired()) break;
        }
        if (asked && confirmation !== 'gone') {
          // Item 7: confirmed (or possibly so), refused, and its close never acknowledged. Nobody holds its id.
          log('error', `${label}.orphan`, { reason });
          return 'unacknowledged';
        }
        // Not acknowledged: the provisional session ended by itself at its deadline; nobody ever held its id.
        log('error', `${label}.undo`, { reason: 'undo-unacknowledged' });
        return 'expired';
      } finally {
        stop = true;
      }
    };
    const end = (reason: string): Promise<SessionClosure> => {
      if (closing) return closing;
      const asked = state !== 'held';
      state = 'closed';
      closing = closeNow(reason, asked);
      return closing;
    };
    /** The store's `confirm`, asked until it answers (at most four calls). It changes what is known, never `state`. */
    const ask = async (holds?: () => boolean): Promise<SessionConfirmation> => {
      // An answered "not confirmed" proves the session gone only when every earlier call answered: a call that
      // failed may still land, judged by the clock reading it carried.
      let uncertain = false;
      for (let tries = 0; tries < 4; tries += 1) {
        // Nothing is confirmed once the session is being ended (`end`).
        if (state !== 'confirming') break;
        try {
          // No await between the caller's check (or `holds`, below) and this call.
          const answer: unknown = await hooks.confirm(id);
          if (answer === true) {
            confirmation = 'confirmed';
            return 'confirmed';
          }
          if (answer === false) {
            confirmation = uncertain ? 'unknown' : 'gone';
            if (state === 'confirming') log('error', `${label}.confirm`, { reason: 'gone-at-confirmation' });
            return confirmation;
          }
          // Neither true nor false (an empty answer, another shape): the store may have applied it. Asked again.
          throw new Error('the confirmation was answered with neither true nor false');
        } catch {
          uncertain = true;
          if (tries === 3 || now() >= deadline) break;
          await sleep(25 * 2 ** tries);
          // No two store calls without a credential check between them: not retried once the credential (or
          // the key set) no longer holds. A check that throws is a credential that does not hold (S1t: this
          // promise never rejects, so nothing a caller stopped waiting for can fail unseen).
          let still: boolean;
          try {
            still = !holds || holds();
          } catch {
            still = false;
          }
          if (!still) break;
        }
      }
      confirmation = 'unknown';
      // Said for a caller that still waits (one that stopped waiting was told so already).
      if (state === 'confirming') log('error', `${label}.confirm`, { reason: 'confirm-unacknowledged' });
      return 'unknown';
    };

    return {
      id,
      deadline,
      marginMs,
      get state() {
        return state;
      },
      alsoClose(other) {
        protectSession(other);
        if (other !== id && !also.includes(other)) also.push(other);
      },
      confirm(holds) {
        if (asking) return asking;
        // Being ended already: nothing is asked. The caller refuses and awaits `end` (the closure under way).
        if (state !== 'held') return Promise.resolve('unknown');
        state = 'confirming';
        confirmation = 'pending';
        let bound: ReturnType<typeof setTimeout> | undefined;
        const waited = new Promise<'unsettled'>((resolve) => {
          bound = setTimeout(() => resolve('unsettled'), confirmWaitMs);
          bound.unref();
        });
        // The first call to the store is made here, in the caller's turn.
        asking = Promise.race([ask(holds), waited]).then((outcome) => {
          clearTimeout(bound);
          if (outcome === 'unsettled') {
            // The call still in flight is not waited for: whatever it answers later changes what the undo knows
            // (`confirmation`), never the answer given here.
            log('error', `${label}.confirm`, { reason: 'confirm-unsettled' });
            return 'unknown';
          }
          // Confirmed for the caller only if nothing started ending the session meanwhile (a client that left).
          if (outcome === 'confirmed') {
            if (state !== 'confirming') return 'unknown';
            state = 'confirmed';
          }
          return outcome;
        });
        return asking;
      },
      close(reason) {
        if (closing) return closing;
        if (state !== 'held') return Promise.resolve('asked');
        return end(reason);
      },
      end,
    };
  };

  return {
    begin,
    async run(hooks, section, register) {
      const open = begin(hooks);
      // The ledger first: the request owes a closure for this id from here on, whatever the store answers.
      register?.(open);
      let handedOn = false;
      try {
        const outcome = await section(open);
        handedOn = outcome.ok === true && open.state === 'held';
        return outcome;
      } finally {
        if (!handedOn) await open.close('refused');
      }
    },
  };
}

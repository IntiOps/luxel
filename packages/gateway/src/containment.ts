// ADR-075 (graded containment, 0.6.0, first delivery): an operator narrows what a running host accepts, without a
// redeploy. Levels of this delivery: `read-only`, `event`, `view`. `user` and `sessions` are later deliveries: a node
// of this delivery treats them as unknown levels (rule 9).
//
// This file holds the list's contract, a memory list, the snapshot a request asks (no store read on the request
// path, decision 6) and the poll both control lists share (the containment list and the build revocation list): rule
// 8 as Amendment 2 leaves it, rule 9 as Amendment 3 leaves it (a malformed row makes the read unreadable). Nothing
// here reads a request, and nothing here runs in the browser.
import { randomBytes } from 'node:crypto';
import type { Logger } from './log.js';
import type { RevocationList } from './support.js';

/** The levels a node of this delivery applies. Any other level of a row is an unknown level: not applied, logged. */
export const CONTAINMENT_LEVELS = ['read-only', 'event', 'view'] as const;
export type ContainmentLevel = (typeof CONTAINMENT_LEVELS)[number];
/** The most active entries a list may hold; a list with more counts as unreadable (rule 9). */
export const CONTAINMENT_MAX_ENTRIES = 256;
export const CONTAINMENT_ENTRY_ID = /^c-[0-9a-f]{12}$/;
export const CONTAINMENT_NODE_ID = /^n-[0-9a-f]{12}$/;
/** A view id, as the compiler and the gateway accept it. */
export const CONTAINMENT_VIEW = /^[a-z][a-z0-9-]{0,62}$/;
/** An event name, as the protocol's grammar has it (`EVENT_NAME`). */
export const CONTAINMENT_EVENT = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9-]*){0,4}$/;
/** The operator's self-declared label and ticket reference: short, printable, no control characters. */
export const CONTAINMENT_LABEL = /^[\x20-\x7e]{1,64}$/;
/** The text a person receives (decision 17), in the gateway's language. */
export const CONTAINED_TEXT = 'Esta acción no está disponible temporalmente.';

/** One row of the list, as a store returns it. Every field but `id` is validated by the node (rule 9). */
export interface ContainmentEntry {
  readonly id: string;
  readonly level: string;
  readonly view?: string | null;
  readonly event?: string | null;
  /** The number of the change that wrote the entry (one sequence for every change of the list). */
  readonly change?: number;
  /** The store's clock, in milliseconds, when the entry was written. */
  readonly at?: number;
  /** The store's clock when the entry ends; absent or null: until released. */
  readonly expiresAt?: number | null;
  /** True when the store's own clock has passed `expiresAt`. A node compares no time: it reads this. */
  readonly expired?: boolean;
  /** Milliseconds left by the store's clock (for `luxel contain --list`). */
  readonly leftMs?: number | null;
}
export interface ContainmentRead {
  /** The number of the last change of the list (0: none yet). A node confirms this number. */
  readonly change: number;
  /** Entries not released: active ones and expired ones whose `expire` row is not written yet. */
  readonly entries: readonly ContainmentEntry[];
}
export interface ContainmentBy {
  /** The operator's self-declared label (`--actor`). Recorded as such, next to the database's own role. */
  readonly actor: string;
  readonly ref?: string;
}
export interface ContainmentTarget {
  readonly level: string;
  readonly view?: string;
  readonly event?: string;
  /** Optional, never a default: the entry ends this many milliseconds after the store's clock at the write. */
  readonly forMs?: number;
}
/** One audited change: what `luxel contain --json` prints. */
export interface ContainmentChange {
  readonly entry: string;
  readonly action: 'contain' | 'release' | 'expire';
  readonly level: string;
  readonly target: string;
  readonly change: number;
  readonly at: number;
  readonly expiresAt: number | null;
  /** How many entries are active after the change. */
  readonly active: number;
}
/** A node's confirmation (A1.6): its own statement, never proof. */
export interface ContainmentAck {
  /** `n-` and 12 hex, random at start; never a host name or an address. */
  readonly node: string;
  /** The first 12 characters of the node's build digest. */
  readonly build: string;
  /** The last change the node applied. */
  readonly change: number;
  /** How many entries the node did not apply as unknown (rule 9). */
  readonly unknown: number;
  /** The node is stopping in order: its row stops counting as a node seen (it would otherwise read as pending for a minute). */
  readonly stopped?: boolean;
}
export interface ContainmentAckRow extends ContainmentAck {
  /** Milliseconds since the node's last confirmation, by the store's clock. */
  readonly ageMs: number;
}
/** One row of the audit (decision 15). */
export interface ContainmentAuditRow {
  readonly change: number;
  readonly entry: string;
  readonly action: string;
  readonly level: string;
  readonly view: string | null;
  readonly event: string | null;
  readonly at: number;
  readonly expiresAt: number | null;
  readonly role: string | null;
  readonly actor: string | null;
  readonly ref: string | null;
}

/**
 * The containment list (decision 5): a sibling of the revocation list, reversible, naming things inside an app.
 * `shared` is true when every node reads the same list. The host calls `initialized`, `read`, `writable` and `ack`
 * and nothing else; `contain`, `release`, `init`, `acks`, `sweep` and `audit` are the operator's command.
 */
export interface ContainmentList {
  readonly kind: string;
  readonly shared: boolean;
  read(): Promise<ContainmentRead>;
  /** Writes the entry and its audit row as one change. Null when an identical active entry exists (nothing to change). */
  contain(target: ContainmentTarget, by: ContainmentBy): Promise<ContainmentChange | null>;
  /** Releases one entry by id, or every active entry with `'all'`. Empty when there was nothing to release. */
  release(entry: string, by: ContainmentBy): Promise<readonly ContainmentChange[]>;
  /** A1.4: whether the connection this list was built with can write the list. Required in production. */
  writable?(): Promise<boolean>;
  /**
   * A3.2: whether the storage the operator creates (`luxel contain --init`) exists. The host asks once, before its
   * first read; `false` is the start refusal LUXEL-S067. A list without it is read directly.
   */
  initialized?(): Promise<boolean>;
  /**
   * A1.6: a node's confirmation after a good read. A failure never affects serving. A3.4: a node that stops in order
   * sends its last one with `stopped: true`; the list records it so that the node no longer counts as seen.
   */
  ack?(ack: ContainmentAck): Promise<void>;
  /** The confirmations the command reports from. */
  acks?(): Promise<readonly ContainmentAckRow[]>;
  /** Writes the `expire` rows of entries the store's clock has passed (A1.9): called by every command. */
  sweep?(): Promise<readonly ContainmentChange[]>;
  /** Creates the list's storage with the operator's credential; returns the grants a host's role needs. */
  init?(): Promise<readonly string[]>;
  audit?(): Promise<readonly ContainmentAuditRow[]>;
}

const targetOf = (level: string, view?: string | null, event?: string | null): string => (level === 'event' ? `${view ?? ''} ${event ?? ''}` : level === 'view' ? (view ?? '') : '');
/** A name is text in its grammar; a value that is not text is never a name, whatever its text would be (A3.9). */
const isName = (grammar: RegExp, value: unknown): value is string => typeof value === 'string' && grammar.test(value);

/**
 * What a command may ask a list to write: a known level with a well-formed target. Null when it is acceptable.
 * A3.9: a malformed target cannot be saved, so every list asks this before it writes.
 */
export function containmentTargetProblem(target: ContainmentTarget): string | null {
  if (!(CONTAINMENT_LEVELS as readonly string[]).includes(target.level)) return 'the level is one of read-only, event, view';
  if (target.level === 'read-only' && (target.view !== undefined || target.event !== undefined)) return 'read-only takes no target';
  if (target.level !== 'read-only' && !isName(CONTAINMENT_VIEW, target.view)) return 'a view id is lowercase letters, digits and dashes';
  if (target.level === 'event' && !isName(CONTAINMENT_EVENT, target.event)) return 'an event name is lowercase words joined by dots (form.submit)';
  if (target.level === 'view' && target.event !== undefined) return 'a view entry takes no event';
  if (target.forMs !== undefined && (!Number.isSafeInteger(target.forMs) || target.forMs < 1000 || target.forMs > 30 * 86_400_000)) return 'a duration is between one second and thirty days';
  return null;
}
export function containmentByProblem(by: ContainmentBy): string | null {
  if (typeof by?.actor !== 'string' || !CONTAINMENT_LABEL.test(by.actor)) return 'an actor label is 1 to 64 printable ASCII characters';
  if (by.ref !== undefined && !CONTAINMENT_LABEL.test(by.ref)) return 'a reference is 1 to 64 printable ASCII characters';
  return null;
}
export const newContainmentEntryId = (): string => `c-${randomBytes(6).toString('hex')}`;
export const newContainmentNodeId = (): string => `n-${randomBytes(6).toString('hex')}`;

/**
 * One process: for tests, development and `luxel test`. The clock is this process's (there is no other store).
 * `writable` answers true unless told otherwise: the host process owns this list, so in production the role check
 * of A1.4 refuses it, which is the honest answer.
 */
export function createMemoryContainmentList(options: { writable?: boolean; now?: () => number } = {}): ContainmentList & { readonly log: ContainmentAuditRow[]; readonly confirmations: Map<string, ContainmentAck & { at: number }> } {
  const now = options.now ?? Date.now;
  const entries = new Map<string, { id: string; level: string; view: string | null; event: string | null; change: number; at: number; expiresAt: number | null }>();
  const log: ContainmentAuditRow[] = [];
  const confirmations = new Map<string, ContainmentAck & { at: number }>();
  let change = 0;
  const active = () => [...entries.values()].filter((e) => e.expiresAt === null || e.expiresAt > now()).length;
  const sweep = (): ContainmentChange[] => {
    const out: ContainmentChange[] = [];
    for (const e of [...entries.values()]) {
      if (e.expiresAt === null || e.expiresAt > now()) continue;
      entries.delete(e.id);
      change += 1;
      log.push({ change, entry: e.id, action: 'expire', level: e.level, view: e.view, event: e.event, at: e.expiresAt, expiresAt: e.expiresAt, role: null, actor: null, ref: null });
      out.push({ entry: e.id, action: 'expire', level: e.level, target: targetOf(e.level, e.view, e.event), change, at: e.expiresAt, expiresAt: e.expiresAt, active: active() });
    }
    return out;
  };
  return {
    kind: 'memory',
    shared: false,
    log,
    confirmations,
    async read() {
      const t = now();
      return {
        change,
        entries: [...entries.values()].map((e) => ({ ...e, expired: e.expiresAt !== null && e.expiresAt <= t, leftMs: e.expiresAt === null ? null : e.expiresAt - t })),
      };
    },
    async contain(target, by) {
      const problem = containmentTargetProblem(target) ?? containmentByProblem(by);
      if (problem) throw new Error(problem);
      sweep();
      const view = target.view ?? null;
      const event = target.event ?? null;
      if ([...entries.values()].some((e) => e.level === target.level && e.view === view && e.event === event)) return null;
      if (active() >= CONTAINMENT_MAX_ENTRIES) throw new Error(`the list holds ${CONTAINMENT_MAX_ENTRIES} active entries: release one first`);
      const at = now();
      change += 1;
      const entry = { id: newContainmentEntryId(), level: target.level, view, event, change, at, expiresAt: target.forMs === undefined ? null : at + target.forMs };
      entries.set(entry.id, entry);
      log.push({ change, entry: entry.id, action: 'contain', level: entry.level, view, event, at, expiresAt: entry.expiresAt, role: 'memory', actor: by.actor, ref: by.ref ?? null });
      return { entry: entry.id, action: 'contain', level: entry.level, target: targetOf(entry.level, view, event), change, at, expiresAt: entry.expiresAt, active: active() };
    },
    async release(id, by) {
      const problem = containmentByProblem(by);
      if (problem) throw new Error(problem);
      sweep();
      const out: ContainmentChange[] = [];
      for (const e of [...entries.values()]) {
        if (id !== 'all' && e.id !== id) continue;
        entries.delete(e.id);
        change += 1;
        const at = now();
        log.push({ change, entry: e.id, action: 'release', level: e.level, view: e.view, event: e.event, at, expiresAt: e.expiresAt, role: 'memory', actor: by.actor, ref: by.ref ?? null });
        out.push({ entry: e.id, action: 'release', level: e.level, target: targetOf(e.level, e.view, e.event), change, at, expiresAt: e.expiresAt, active: active() });
      }
      return out;
    },
    writable: async () => options.writable ?? true,
    // There is no storage to create: the list is the process's own memory.
    initialized: async () => true,
    async ack(ack) {
      confirmations.set(ack.node, { ...ack, at: ack.stopped ? now() - 86_400_000 : now() });
    },
    acks: async () => [...confirmations.values()].map(({ at, ...ack }) => ({ ...ack, ageMs: now() - at })),
    sweep: async () => sweep(),
    init: async () => [],
    audit: async () => [...log],
  };
}

/** Why a request is refused: a fixed word of the log's closed list, and the entry that refuses it (none for a stale list). */
export interface Contained {
  readonly reason: 'contained-view' | 'contained-event' | 'contained-read-only' | 'contained-stale';
  readonly entry?: string;
}
/**
 * What a node applies: one immutable object, swapped whole by the poll. `staleWrites` is rule 8 past the ceiling
 * (A2.1): a control list unreadable for longer than `LUXEL_CONTROL_STALE_MAX_MS` refuses writes as `read-only` does.
 */
export interface ContainmentSnapshot {
  readonly readOnly: string | null;
  readonly staleWrites: boolean;
  readonly views: ReadonlyMap<string, string>;
  readonly events: ReadonlyMap<string, string>;
}
export const NO_CONTAINMENT: ContainmentSnapshot = Object.freeze({ readOnly: null, staleWrites: false, views: new Map<string, string>(), events: new Map<string, string>() });
const eventKey = (view: string, event: string): string => `${view}\n${event}`;

/**
 * The one question a request asks (decisions 11 to 13). Order: `view`, `event`, then for a write `read-only` and the
 * stale ceiling. `contractView`: a dynamic surface is matched through its contract view as well as its own id.
 * `event` undefined: a state load, a page or a part's view test. `write`: the manifest declares no `read: true`.
 */
export function containedBy(snapshot: ContainmentSnapshot, view: string, contractView: string | undefined, event: string | undefined, write: boolean): Contained | null {
  if (snapshot.views.size) {
    const entry = snapshot.views.get(view) ?? (contractView === undefined ? undefined : snapshot.views.get(contractView));
    if (entry !== undefined) return { reason: 'contained-view', entry };
  }
  if (event !== undefined && snapshot.events.size) {
    const entry = snapshot.events.get(eventKey(view, event)) ?? (contractView === undefined ? undefined : snapshot.events.get(eventKey(contractView, event)));
    if (entry !== undefined) return { reason: 'contained-event', entry };
  }
  if (write) {
    if (snapshot.readOnly !== null) return { reason: 'contained-read-only', entry: snapshot.readOnly };
    if (snapshot.staleWrites) return { reason: 'contained-stale' };
  }
  return null;
}

/** What this node's build declares: its views and each view's events (the signed manifests). */
export interface DeclaredTargets {
  hasView(view: string): boolean;
  hasEvent(view: string, event: string): boolean;
}
export interface AppliedEntries {
  readonly snapshot: ContainmentSnapshot;
  /** Entry id → level, for the entries this node applies. */
  readonly applied: ReadonlyMap<string, ContainmentLevel>;
  /** Entries the list returned as expired by its own clock: not applied. */
  readonly expired: ReadonlySet<string>;
  readonly unknownLevel: number;
  readonly unknownTarget: number;
}

const isLevel = (level: string): level is ContainmentLevel => (CONTAINMENT_LEVELS as readonly string[]).includes(level);
/** A target field a row does not carry: null (a store's empty column) or missing. */
const absent = (value: unknown): boolean => value === null || value === undefined;
/** The shape of a known level's target, as a command writes it (`containmentTargetProblem`). */
function wellFormedTarget(level: ContainmentLevel, view: unknown, event: unknown): boolean {
  if (level === 'read-only') return absent(view) && absent(event);
  if (level === 'view') return isName(CONTAINMENT_VIEW, view) && absent(event);
  return isName(CONTAINMENT_VIEW, view) && isName(CONTAINMENT_EVENT, event);
}

/**
 * A3.9: a row a command could have written. An object with an entry id and a level that is text; for a level this
 * node knows, the target is that level's shape. A row of a level it does not know is not judged further: its target
 * belongs to that level.
 */
function wellFormedRow(row: unknown): row is ContainmentEntry & { readonly id: string; readonly level: string } {
  if (row === null || typeof row !== 'object' || Array.isArray(row)) return false;
  const entry = row as { id?: unknown; level?: unknown; view?: unknown; event?: unknown };
  if (typeof entry.id !== 'string' || !CONTAINMENT_ENTRY_ID.test(entry.id) || typeof entry.level !== 'string') return false;
  return !isLevel(entry.level) || wellFormedTarget(entry.level, entry.view, entry.event);
}

/**
 * Rule 9 as Amendment 3 leaves it (A3.9). An unknown level (a newer command's) and a well-formed target this build
 * does not declare (another build's) are not applied and are counted; they never void the other rows. A MALFORMED
 * row (not an object, no entry id, a level that is not text, or a known level whose target is not that level's shape)
 * is one no command could have written: the whole read throws and counts as unreadable (rule 8), so the node keeps
 * the list it had. More than the cap, or something that is not a list, throws as well.
 */
export function applyEntries(read: ContainmentRead, declared: DeclaredTargets, staleWrites = false): AppliedEntries {
  if (read === null || typeof read !== 'object' || !Array.isArray(read.entries) || !Number.isSafeInteger(read.change) || read.change < 0) throw new Error('containment: the list did not parse');
  const views = new Map<string, string>();
  const events = new Map<string, string>();
  const applied = new Map<string, ContainmentLevel>();
  const expired = new Set<string>();
  let readOnly: string | null = null;
  let unknownLevel = 0;
  let unknownTarget = 0;
  let active = 0;
  for (const row of read.entries as readonly unknown[]) {
    if (!wellFormedRow(row)) throw new Error('containment: a row of the list is malformed');
    const { id, level } = row;
    if (row.expired === true) {
      expired.add(id);
      continue;
    }
    active += 1;
    if (active > CONTAINMENT_MAX_ENTRIES) throw new Error('containment: the list holds more entries than the cap');
    if (!isLevel(level)) {
      unknownLevel += 1;
      continue;
    }
    // A known level and a well-formed target: what is left to ask is whether this build declares it.
    const view = row.view as string;
    const event = row.event as string;
    if (level === 'read-only') {
      readOnly ??= id;
      applied.set(id, 'read-only');
    } else if (level === 'view') {
      if (!declared.hasView(view)) unknownTarget += 1;
      else {
        if (!views.has(view)) views.set(view, id);
        applied.set(id, 'view');
      }
    } else if (!declared.hasEvent(view, event)) unknownTarget += 1;
    else {
      if (!events.has(eventKey(view, event))) events.set(eventKey(view, event), id);
      applied.set(id, 'event');
    }
  }
  return { snapshot: Object.freeze({ readOnly, staleWrites, views, events }), applied, expired, unknownLevel, unknownTarget };
}

export interface ControlPollOptions {
  revocations: RevocationList;
  containment?: ContainmentList;
  /** This node's build digest (64 hex). */
  digest: string;
  declared: DeclaredTargets;
  /** `LUXEL_CONTROL_STALE_MAX_MS`; 0: no ceiling (never in production). */
  staleMaxMs: number;
  log: Logger;
  /** A monotonic clock in milliseconds. No wall clock is compared (A1.3). */
  now?: () => number;
  node?: string;
}
/** A3.2: the containment list says its storage does not exist. The host turns it into the start refusal LUXEL-S067. */
export class ContainmentUninitializedError extends Error {
  constructor() {
    super('containment: the storage of the list does not exist (luxel contain --init)');
  }
}

export interface ControlPoll {
  /**
   * The first read of both lists. It throws when a list cannot be read: a node that never read a list does not start.
   * A3.2: a containment list that says its storage does not exist is not read: `ContainmentUninitializedError`.
   */
  first(): Promise<{ revoked: boolean }>;
  /** The node's confirmation of what it applied at its first read (A1.6); later ones follow each good read. */
  confirm(): void;
  /** One poll: both lists, in the same tick. Never throws. */
  tick(): Promise<void>;
  /** The snapshot a request asks: one call, no store read. */
  snapshot(): ContainmentSnapshot;
  revoked(): boolean;
  /** `/healthz`'s field: `stale` from the first failed read of either list until its next good read. */
  controls(): 'ok' | 'stale';
  /** An orderly stop: the node's confirmation is marked stopped (best effort, bounded; never throws). */
  leave(): Promise<void>;
  readonly node: string;
}
type ListName = 'revocations' | 'containment';
const REPEAT_MS = 60_000;

/**
 * The poll of both control lists (decisions 6 to 8; A1.3 and A2.1 for the ceiling). Per list: the last good read,
 * since when it fails, and what was last said about it. A list that cannot be read keeps its last decision entirely;
 * past the ceiling writes are refused (`staleWrites`) until the first good read, which lifts it in the same tick.
 */
export function createControlPoll(options: ControlPollOptions): ControlPoll {
  const { revocations, containment, digest, declared, staleMaxMs, log } = options;
  const now = options.now ?? (() => performance.now());
  const node = options.node ?? newContainmentNodeId();
  const lists: Record<ListName, { failingSince: number | null; saidAt: number; ceilingSaidAt: number | null; busy: boolean }> = {
    revocations: { failingSince: null, saidAt: 0, ceilingSaidAt: null, busy: false },
    containment: { failingSince: null, saidAt: 0, ceilingSaidAt: null, busy: false },
  };
  let revoked = false;
  let lastRead: ContainmentRead = { change: 0, entries: [] };
  let current: AppliedEntries = applyEntries(lastRead, declared);
  let unknownSaid = '0/0';
  let ackSaidAt: number | null = null;
  const names: ListName[] = containment ? ['revocations', 'containment'] : ['revocations'];
  const pastCeiling = (): boolean => staleMaxMs > 0 && names.some((name) => lists[name].failingSince !== null && now() - (lists[name].failingSince as number) >= staleMaxMs);

  /** Rebuilds the snapshot with the current ceiling state; swapped whole. */
  const swap = (applied: AppliedEntries): void => {
    const staleWrites = pastCeiling();
    current = applied.snapshot.staleWrites === staleWrites ? applied : { ...applied, snapshot: Object.freeze({ ...applied.snapshot, staleWrites }) };
  };
  const failed = (name: ListName): void => {
    const list = lists[name];
    const t = now();
    if (list.failingSince === null) {
      list.failingSince = t;
      list.saidAt = t;
      log('warn', 'luxel.control.list', { reason: 'list-unreadable', list: name, staleMs: 0 });
    } else if (t - list.saidAt >= REPEAT_MS) {
      list.saidAt = t;
      log('warn', 'luxel.control.list', { reason: 'list-unreadable', list: name, staleMs: Math.round(t - list.failingSince) });
    }
    if (staleMaxMs > 0 && t - list.failingSince >= staleMaxMs && (list.ceilingSaidAt === null || t - list.ceilingSaidAt >= REPEAT_MS)) {
      list.ceilingSaidAt = t;
      log('error', 'luxel.control.list', { reason: 'list-stale-ceiling', list: name, staleMs: Math.round(t - list.failingSince) });
    }
    swap(current);
  };
  const good = (name: ListName): void => {
    const list = lists[name];
    if (list.failingSince !== null) log('info', 'luxel.control.list', { reason: 'list-readable', list: name, staleMs: Math.round(now() - list.failingSince) });
    list.failingSince = null;
    list.ceilingSaidAt = null;
  };
  const sawRevocations = (digests: readonly string[]): void => {
    if (!Array.isArray(digests)) throw new Error('revocations: the list did not parse');
    const listed = digests.includes(digest);
    if (!revoked && listed) log('error', 'luxel.revoked', { build: digest.slice(0, 12) });
    revoked = revoked || listed;
  };
  const sawContainment = (read: ContainmentRead, say: boolean): void => {
    const next = applyEntries(read, declared);
    if (say) {
      const active = next.applied.size;
      // A3.6: the entry's level is the field `control`; a line's `level` is its severity.
      for (const [id, level] of next.applied) if (!current.applied.has(id)) log('warn', 'luxel.containment', { reason: 'containment-applied', entry: id, control: level, active });
      for (const [id, level] of current.applied) {
        if (next.applied.has(id)) continue;
        log('warn', 'luxel.containment', { reason: next.expired.has(id) ? 'containment-expired' : 'containment-released', entry: id, control: level, active });
      }
    }
    const unknown = `${next.unknownLevel}/${next.unknownTarget}`;
    if (unknown !== unknownSaid) {
      if (next.unknownLevel) log('warn', 'luxel.containment', { reason: 'unknown-level', count: next.unknownLevel });
      if (next.unknownTarget) log('warn', 'luxel.containment', { reason: 'unknown-target', count: next.unknownTarget });
      unknownSaid = unknown;
    }
    lastRead = read;
    // The poll's swap: from here on every request asks the new snapshot.
    swap(next);
  };
  const confirm = (): void => {
    if (!containment?.ack) return;
    const ack: ContainmentAck = { node, build: digest.slice(0, 12), change: lastRead.change, unknown: current.unknownLevel + current.unknownTarget };
    Promise.resolve()
      .then(() => (containment.ack as NonNullable<ContainmentList['ack']>)(ack))
      .then(
        () => {
          ackSaidAt = null;
        },
        () => {
          const t = now();
          if (ackSaidAt !== null && t - ackSaidAt < REPEAT_MS) return;
          ackSaidAt = t;
          log('warn', 'luxel.control.list', { reason: 'ack-failed', list: 'containment' });
        },
      );
  };
  const readOne = async (name: ListName): Promise<void> => {
    const list = lists[name];
    // A read still pending from the last tick (a store that hangs): this tick counts as a failed read.
    if (list.busy) return failed(name);
    list.busy = true;
    try {
      if (name === 'revocations') sawRevocations(await Reflect.apply(revocations.list, revocations, []));
      else sawContainment(await (containment as ContainmentList).read(), true);
      good(name);
      swap(current);
      if (name === 'containment') confirm();
    } catch {
      failed(name);
    } finally {
      list.busy = false;
    }
  };
  return {
    node,
    async first() {
      sawRevocations(await Reflect.apply(revocations.list, revocations, []));
      if (containment) {
        // A3.2: asked after the revocation list was read (as before, that read comes first) and before this list is.
        const ask = containment.initialized;
        if (typeof ask === 'function' && (await Reflect.apply(ask, containment, [])) === false) throw new ContainmentUninitializedError();
        // No confirmation yet: the host confirms once it has decided to serve (`confirm`), not before its role check.
        sawContainment(await containment.read(), true);
      }
      return { revoked };
    },
    confirm,
    async tick() {
      await Promise.all(names.map((name) => readOne(name)));
    },
    snapshot: () => current.snapshot,
    async leave() {
      if (!containment?.ack) return;
      const ack: ContainmentAck = { node, build: digest.slice(0, 12), change: lastRead.change, unknown: current.unknownLevel + current.unknownTarget, stopped: true };
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.resolve().then(() => (containment.ack as NonNullable<ContainmentList['ack']>)(ack)).catch(() => {}),
        new Promise<void>((done) => {
          timer = setTimeout(done, 1_000);
        }),
      ]);
      clearTimeout(timer);
    },
    revoked: () => revoked,
    controls: () => (names.some((name) => lists[name].failingSince !== null) ? 'stale' : 'ok'),
  };
}

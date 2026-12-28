// 0.6.0 (ADR-075, graded containment, first delivery): the operator's commands.
//
//   luxel contain --init [--host-role <role>]           create the list's storage with THIS credential (the operator's)
//                                                       and print the grants the host's role needs
//   luxel contain read-only            --actor <label>  refuse every event the manifest does not declare a read
//   luxel contain event <view> <event> --actor <label>  refuse one event of one view
//   luxel contain view <view>          --actor <label>  refuse a view: its page, its state, its events
//       [--for <30s|30m|2h|1d>] [--ref <ticket>] [--any-build] [--wait <ms>] [--nodes <n>] [--json] [--out <dir>]
//   luxel contain --list [--nodes <n>] [--json]         the active entries, the time each has left, the nodes
//   luxel release <entry-id> | --all   --actor <label>  [--ref <ticket>] [--wait <ms>] [--nodes <n>] [--json]
//
// The command imports the app's bindings (as `luxel revoke` does) and writes through their `containment` list with
// the credential of the environment it runs in: the operator's, never the host's (a host whose role can write the
// list does not start in production, LUXEL-S066). `--actor` is the operator's own label, recorded as such next to
// the database role.
//
// Exit codes (ADR-075 Amendment 3, A3.7), for `contain <level>`, `release` and `contain --list`:
//   0  written (or listed); at least one node was seen, every node seen applied the change, none missing against --nodes
//   1  failure: nothing written
//   2  usage: nothing written
//   3  nothing to change (the same entry is active; nothing to release); said before any node is counted
//   4  written; at least one node seen, but not applied everywhere within --wait (a node pending, or fewer than --nodes)
//   5  written, not confirmed: no node was seen within --wait (for --list: no node confirms what is listed)
// `contain --init` exits 0 or 1. Exit 0 never means "no node was asked".
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type ContainmentAckRow, type ContainmentChange, type ContainmentList, containmentByProblem, containmentTargetProblem, readHostConfig } from '@luxel-framework/gateway';
import { LOAD_EVENT } from '@luxel-framework/protocol';

const USAGE =
  'usage: luxel contain read-only | event <view> <event> | view <view>  --actor <label> [--for <30m|2h>] [--ref <ticket>] [--any-build] [--wait <ms>] [--nodes <n>] [--json] [--out <dir>]\n' +
  '       luxel contain --list [--nodes <n>] [--json] | luxel contain --init [--host-role <role>]\n' +
  '       luxel release <entry-id> | --all  --actor <label> [--ref <ticket>] [--wait <ms>] [--nodes <n>] [--json]';
const DEFAULT_WAIT_MS = 15_000;
/** A node is "seen" while its confirmation is younger than this, by the store's clock (A1.6). */
const SEEN_MS = 60_000;
const UNITS: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };
/** A3.8: the event names the framework reserves. The command contains none of them by name, for any build. */
const RESERVED_EVENTS: readonly string[] = [LOAD_EVENT];

class Usage extends Error {}
export interface NodesReport {
  seen: number;
  applied: number;
  pending: number;
  unknown: number;
  missing: number;
}

function duration(text: string): number {
  const match = /^([1-9][0-9]{0,5})([smhd])$/.exec(text);
  if (!match) throw new Usage('--for takes a duration such as 30s, 30m, 2h or 1d');
  return Number(match[1]) * (UNITS[match[2] as string] as number);
}

interface Parsed {
  positional: string[];
  actor?: string;
  ref?: string;
  forMs?: number;
  waitMs: number;
  nodes?: number;
  hostRole?: string;
  out?: string;
  root: string;
  json: boolean;
  list: boolean;
  init: boolean;
  all: boolean;
  anyBuild: boolean;
}
function parse(args: readonly string[]): Parsed {
  const parsed: Parsed = { positional: [], waitMs: DEFAULT_WAIT_MS, root: process.cwd(), json: false, list: false, init: false, all: false, anyBuild: false };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string;
    const value = (): string => {
      const next = args[++i];
      if (next === undefined || next.startsWith('--')) throw new Usage(`${arg} needs a value`);
      return next;
    };
    if (arg === '--json') parsed.json = true;
    else if (arg === '--list') parsed.list = true;
    else if (arg === '--init') parsed.init = true;
    else if (arg === '--all') parsed.all = true;
    else if (arg === '--any-build') parsed.anyBuild = true;
    else if (arg === '--actor') parsed.actor = value();
    else if (arg === '--ref') parsed.ref = value();
    else if (arg === '--for') parsed.forMs = duration(value());
    else if (arg === '--out') parsed.out = value();
    else if (arg === '--root') parsed.root = resolve(value());
    else if (arg === '--host-role') {
      parsed.hostRole = value();
      if (!/^[a-z_][a-z0-9_]{0,62}$/.test(parsed.hostRole)) throw new Usage('--host-role takes a plain role name');
    } else if (arg === '--wait' || arg === '--nodes') {
      const text = value();
      if (!/^(0|[1-9][0-9]{0,6})$/.test(text)) throw new Usage(`${arg} takes a whole number`);
      if (arg === '--wait') parsed.waitMs = Number(text);
      else parsed.nodes = Number(text);
    } else if (arg.startsWith('-')) throw new Usage(`unknown option ${arg}`);
    else parsed.positional.push(arg);
  }
  return parsed;
}

/** The names this build declares: its views and each view's events, from the build's own manifests. */
function declaredIn(dir: string, views: Record<string, { manifest?: string }>): { hasView(view: string): boolean; hasEvent(view: string, event: string): boolean } {
  const eventsOf = (view: string): string[] => {
    const file = Object.hasOwn(views, view) ? views[view]?.manifest : undefined;
    if (!file) return [];
    try {
      const manifest = JSON.parse(readFileSync(join(dir, file), 'utf8')) as { events?: { event?: unknown }[] };
      return (manifest.events ?? []).map((e) => String(e.event));
    } catch {
      return [];
    }
  };
  return { hasView: (view) => Object.hasOwn(views, view), hasEvent: (view, event) => eventsOf(view).includes(event) };
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
function report(acks: readonly ContainmentAckRow[], change: number, nodes: number | undefined): NodesReport {
  const seen = acks.filter((ack) => ack.ageMs < SEEN_MS);
  const applied = seen.filter((ack) => ack.change >= change).length;
  return { seen: seen.length, applied, pending: seen.length - applied, unknown: seen.filter((ack) => ack.unknown > 0).length, missing: nodes === undefined ? 0 : Math.max(0, nodes - seen.length) };
}
/** A1.6: waits until every node seen confirms `change` (and none is missing), or `waitMs` passes. */
async function confirmations(list: ContainmentList, change: number, waitMs: number, nodes: number | undefined): Promise<{ nodes: NodesReport; waitedMs: number }> {
  const started = performance.now();
  if (!list.acks) return { nodes: { seen: 0, applied: 0, pending: 0, unknown: 0, missing: nodes ?? 0 }, waitedMs: 0 };
  for (;;) {
    const now = report(await list.acks(), change, nodes);
    const waitedMs = Math.round(performance.now() - started);
    if ((now.pending === 0 && now.missing === 0 && now.seen > 0) || waitedMs >= waitMs) return { nodes: now, waitedMs };
    await sleep(Math.min(100, Math.max(1, waitMs - waitedMs)));
  }
}
/** A3.7: 0 only when at least one node was seen and every node seen applied; 5 when none was seen; else 4. */
const exitFor = (nodes: NodesReport): 0 | 4 | 5 => (nodes.seen === 0 ? 5 : nodes.pending === 0 && nodes.missing === 0 ? 0 : 4);
const nodesText = (nodes: NodesReport): string => `nodes: ${nodes.applied} applied, ${nodes.pending} pending, ${nodes.missing} missing (${nodes.seen} seen${nodes.unknown ? `, ${nodes.unknown} with entries they do not know` : ''})`;
const leftText = (ms: number | null | undefined): string => (ms === null || ms === undefined ? 'until released' : `${Math.max(0, Math.ceil(ms / 1000))} s left`);

/** Runs `luxel contain …` or `luxel release …`; returns the exit code. */
export async function runContainment(command: 'contain' | 'release', args: readonly string[]): Promise<number> {
  const say = (text: string) => process.stdout.write(`${text}\n`);
  let parsed: Parsed;
  try {
    parsed = parse(args);
    const [level, ...names] = parsed.positional;
    if (command === 'contain' && !parsed.list && !parsed.init) {
      if (level !== 'read-only' && level !== 'event' && level !== 'view') throw new Usage('the level is read-only, event or view');
      if (names.length !== (level === 'read-only' ? 0 : level === 'view' ? 1 : 2)) throw new Usage(level === 'read-only' ? 'read-only takes no target' : level === 'view' ? 'view takes a view id' : 'event takes a view id and an event name');
    }
    if (command === 'release' && parsed.all === (parsed.positional.length === 1)) throw new Usage('release takes one entry id, or --all');
    const changes = !(command === 'contain' && (parsed.list || parsed.init));
    // A2.4: no change of the list without the operator's label.
    if (changes && parsed.actor === undefined) throw new Usage(`--actor <label> is required: luxel ${command} records who made the change`);
    if (changes) {
      const problem = containmentByProblem({ actor: parsed.actor as string, ...(parsed.ref === undefined ? {} : { ref: parsed.ref }) });
      if (problem) throw new Usage(problem);
    }
  } catch (error) {
    if (!(error instanceof Usage)) throw error;
    process.stderr.write(`luxel ${command}: ${error.message}\n${USAGE}\n`);
    return 2;
  }
  try {
    const dir = parsed.out ? resolve(parsed.root, parsed.out) : ([parsed.root, join(parsed.root, 'dist')].find((d) => existsSync(join(d, 'luxel.config.json'))) ?? parsed.root);
    const { config } = readHostConfig(join(dir, 'luxel.config.json'));
    const bindings = (await import(pathToFileURL(resolve(dir, config.bindings)).href)) as { containment?: ContainmentList };
    const list = bindings.containment;
    if (!list) throw new Error('the bindings export no containment list (containment): this host has no containment. See docs/guide/production.md');
    const by = { actor: parsed.actor as string, ...(parsed.ref === undefined ? {} : { ref: parsed.ref }) };

    if (parsed.init) {
      if (!list.init) throw new Error(`the ${list.kind} containment list has no storage to create`);
      const grants = (await list.init()).map((grant) => `${grant.replace('<host_role>', parsed.hostRole ?? '<host_role>')};`);
      say(`luxel contain: the ${list.kind} list is ready, owned by the role this command ran as.`);
      if (grants.length) say(`Grant the host's role (never this one) what it needs and nothing else:\n${grants.join('\n')}`);
      return 0;
    }
    // A1.9: an expiry's audit row is written by the next command that reads the list.
    const expired = (await list.sweep?.()) ?? [];

    if (parsed.list) {
      const read = await list.read();
      const entries = read.entries.filter((e) => e.expired !== true).map((e) => ({ entry: e.id, level: e.level, target: e.level === 'event' ? `${e.view ?? ''} ${e.event ?? ''}` : e.level === 'view' ? (e.view ?? '') : '', at: e.at ?? null, expiresAt: e.expiresAt ?? null, leftMs: e.leftMs ?? null }));
      const { nodes } = await confirmations(list, read.change, 0, parsed.nodes);
      if (parsed.json) say(JSON.stringify({ store: list.kind, active: entries.length, entries, expired: expired.map((c) => c.entry), nodes }));
      else {
        for (const e of entries) say(`  ${e.entry}  ${e.level.padEnd(9)} ${e.target.padEnd(40)} ${leftText(e.leftMs)}`);
        say(`luxel contain: ${entries.length} active in the ${list.kind} list; ${nodesText(nodes)}`);
      }
      const exit = exitFor(nodes);
      if (exit === 5) process.stderr.write('luxel contain: no node was seen: nothing confirms what is listed (exit 5)\n');
      return exit;
    }

    let written: readonly ContainmentChange[];
    if (command === 'contain') {
      const [level, view, event] = parsed.positional as [string, string | undefined, string | undefined];
      const target = { level, ...(view === undefined ? {} : { view }), ...(event === undefined ? {} : { event }), ...(parsed.forMs === undefined ? {} : { forMs: parsed.forMs }) };
      // A3.9: a malformed target is refused here, before anything is written (the lists and the table refuse it too).
      const problem = containmentTargetProblem(target);
      if (problem) throw new Error(problem);
      // A3.8: a reserved name is never contained by name, whatever the build declares and with --any-build too.
      if (event !== undefined && RESERVED_EVENTS.includes(event)) throw new Error(`${event} is a reserved name: the framework's own read is not contained by name. To refuse a view's load, contain the view: luxel contain view ${view} --actor <label>`);
      // Rule 9: a name this build does not declare would be applied by no node of this build.
      if (!parsed.anyBuild && view !== undefined) {
        const declared = declaredIn(dir, config.views);
        if (!declared.hasView(view) || (event !== undefined && !declared.hasEvent(view, event))) throw new Error(`this build does not declare that ${event === undefined ? 'view' : 'event'} (--any-build writes the entry anyway, for nodes of another build)`);
      }
      const change = await list.contain(target, by);
      written = change ? [change] : [];
    } else written = await list.release(parsed.all ? 'all' : (parsed.positional[0] as string), by);

    if (!written.length) {
      if (parsed.json) say(JSON.stringify({ changed: false, store: list.kind }));
      else say(`luxel ${command}: nothing to change in the ${list.kind} list`);
      return 3;
    }
    const last = written[written.length - 1] as ContainmentChange;
    const { nodes, waitedMs } = await confirmations(list, last.change, parsed.waitMs, parsed.nodes);
    if (command === 'contain') {
      if (parsed.json) say(JSON.stringify({ entry: last.entry, level: last.level, target: last.target, at: last.at, expiresAt: last.expiresAt, store: list.kind, active: last.active, change: last.change, nodes, waitedMs }));
      else say(`luxel contain: ${last.entry} (${last.level}${last.target ? ` ${last.target}` : ''}) written to the ${list.kind} list, ${last.expiresAt === null ? 'until released' : `for ${Math.round((last.expiresAt - last.at) / 1000)} s`}; ${last.active} active; ${nodesText(nodes)}\nUndo: luxel release ${last.entry} --actor <label>`);
    } else if (parsed.json) say(JSON.stringify({ released: written.map((c) => ({ entry: c.entry, level: c.level, target: c.target, at: c.at })), store: list.kind, active: last.active, change: last.change, nodes, waitedMs }));
    else say(`luxel release: ${written.map((c) => c.entry).join(', ')} released in the ${list.kind} list; ${last.active} active; ${nodesText(nodes)}`);
    const exit = exitFor(nodes);
    if (exit === 5) process.stderr.write(`luxel ${command}: written, not confirmed: no node was seen within ${parsed.waitMs} ms (exit 5)\n`);
    if (exit === 4) process.stderr.write(`luxel ${command}: written, but not applied on every node within ${parsed.waitMs} ms (exit 4)\n`);
    return exit;
  } catch (error) {
    process.stderr.write(`luxel ${command}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

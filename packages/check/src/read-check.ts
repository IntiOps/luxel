// Sprint 11 (SEC-READ, ADR-050): a READ event (`effect: 'read'`) has no effect: no event id, no
// idempotency, a read-only connection. `luxel build` refuses a read handler that writes, as far as
// its own text shows it (LUXEL-E055):
//   - it reads `ctx.eventId` (a read has none);
//   - it holds an SQL statement that writes (INSERT, UPDATE … SET, DELETE, MERGE, TRUNCATE, CREATE,
//     DROP, ALTER, GRANT, COPY … FROM);
//   - it calls a store's `write(`.
// The check reads the handler's own source, not the helpers it calls: the read-only connection
// (EventStore `read(…, { readOnly: true })`) is what stops a write a helper makes (ADR-050).
import type { Diagnostic } from './diagnostics.js';
import { diagnostic } from './diagnostics.js';

const SQL_WRITE = /\b(INSERT\s+INTO|UPDATE\s+[A-Za-z_"][\w".]*\s+SET|DELETE\s+FROM|MERGE\s+INTO|TRUNCATE\b|CREATE\s+(TABLE|INDEX|SCHEMA|VIEW|SEQUENCE|TYPE|FUNCTION)|DROP\s+(TABLE|INDEX|SCHEMA|VIEW|SEQUENCE|TYPE|FUNCTION)|ALTER\s+(TABLE|INDEX|SCHEMA|VIEW|SEQUENCE|TYPE)|GRANT\s|COPY\s+[\w".]+\s+FROM)/i;

/** The end of the call that starts at `open` (an opening parenthesis), skipping strings and comments. */
function closing(source: string, open: number): number {
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    const c = source[i];
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      for (i += 1; i < source.length && source[i] !== quote; i += 1) if (source[i] === '\\') i += 1;
      continue;
    }
    if (c === '/' && source[i + 1] === '/') {
      i = source.indexOf('\n', i);
      if (i < 0) return source.length;
      continue;
    }
    if (c === '/' && source[i + 1] === '*') {
      i = source.indexOf('*/', i + 2) + 1;
      if (i <= 0) return source.length;
      continue;
    }
    if (c === '(' || c === '{' || c === '[') depth += 1;
    else if (c === ')' || c === '}' || c === ']') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return source.length;
}

const position = (source: string, index: number) => {
  const before = source.slice(0, index).split('\n');
  return { line: before.length, column: (before.at(-1)?.length ?? 0) + 1 };
};

/** Why a read handler's own text shows a write, or null. One rule for every way a handler is written. */
function readProblem(text: string): string | null {
  return /\bctx\s*\.\s*eventId\b|\beventId\b/.test(text)
    ? 'reads the event id, which a read does not have'
    : SQL_WRITE.test(text)
      ? `holds an SQL statement that writes (${(SQL_WRITE.exec(text)?.[1] ?? '').replace(/\s+/g, ' ').trim()})`
      : /\.\s*write\s*\(/.test(text)
        ? "calls a store's write()"
        : null;
}
const STATIC_READS = /\b(session|userId|roles|scopes?)\b/;

/**
 * `refs`: the generated `events.<key>` → [view, event]; `isRead(view, event)` from the contract.
 * Returns one diagnostic per read handler that writes.
 */
export function checkReadHandlers(file: string, source: string, refs: ReadonlyMap<string, readonly [string, string]>, isRead: (view: string, event: string) => boolean): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const m of source.matchAll(/\bdefineEvent\s*\(\s*events\.([A-Za-z_$][\w$]*)\s*,/g)) {
    const ref = refs.get(m[1] as string);
    if (!ref || !isRead(ref[0], ref[1])) continue;
    const open = (m.index as number) + m[0].indexOf('(');
    const text = source.slice(open, closing(source, open) + 1);
    const at = { file, ...position(source, m.index as number) };
    const why = readProblem(text);
    if (why) {
      out.push(
        diagnostic(
          'LUXEL-E055',
          at,
          `The handler of "${ref[1]}" (view "${ref[0]}") is a read (effect: 'read') and ${why}.`,
          "A read changes nothing: no event id, no idempotency, a read-only connection. If it changes data, make it a write (remove effect: 'read' from its policy in server/contract.ts).",
        ),
      );
    }
  }
  return out;
}

/**
 * Sprint 11 (SEC-STATIC-REVIEW, ADR-049): the load of a STATIC view runs once, at start-up, without a
 * session, and what it returns is shown to everyone. Its context has no session, user, roles or
 * scopes; `luxel build` (and `luxel check` on the bundle) refuses a static load whose own text reads
 * them (LUXEL-E056). At run time the context has no `session` either: reading it throws.
 */
export function checkStaticLoads(file: string, source: string, refs: ReadonlyMap<string, string>, isStatic: (view: string) => boolean): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const m of source.matchAll(/\bdefineLoad\s*\(\s*views\.([A-Za-z_$][\w$]*)\s*,/g)) {
    const view = refs.get(m[1] as string);
    if (!view || !isStatic(view)) continue;
    const open = (m.index as number) + m[0].indexOf('(');
    const text = source.slice(open, closing(source, open) + 1);
    const found = STATIC_READS.exec(text);
    if (found) {
      out.push(
        diagnostic(
          'LUXEL-E056',
          { file, ...position(source, m.index as number) },
          `The load of the static view "${view}" reads "${found[1]}". A static view is filled once, at start-up, for everyone: there is no session, user, role or scope.`,
          'Show only what is the same for everyone, or make the view non-static (drop static: true) to read the session.',
        ),
      );
    }
  }
  return out;
}

/**
 * Sprint 11 (red team RT-4, RT-1): sign-in handlers and their limits, from their own text.
 *   - a view whose accountLimit is "handler" must read `ctx.throttled` in every handler that signs
 *     in (LUXEL-E057): otherwise the per-account limit is gone;
 *   - a public view whose handler signs in, with no `identity`, has no per-account limit
 *     (LUXEL-W004, a warning: the address limit still applies).
 */
export function checkSignInLimits(
  file: string,
  source: string,
  refs: ReadonlyMap<string, readonly [string, string]>,
  view: (viewId: string) => { public?: boolean; identity?: string; accountLimit?: string } | undefined,
): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const m of source.matchAll(/\bdefineEvent\s*\(\s*events\.([A-Za-z_$][\w$]*)\s*,/g)) {
    const ref = refs.get(m[1] as string);
    if (!ref) continue;
    const open = (m.index as number) + m[0].indexOf('(');
    const text = source.slice(open, closing(source, open) + 1);
    if (!/\bsignIn\s*\(/.test(text)) continue;
    const spec = view(ref[0]);
    const at = { file, ...position(source, m.index as number) };
    if (spec?.accountLimit === 'handler' && !/\bthrottled\b/.test(text)) {
      out.push(diagnostic('LUXEL-E057', at, `The sign-in handler of "${ref[1]}" (view "${ref[0]}") never reads ctx.throttled, and the view's accountLimit is "handler": its per-account limit would be gone.`, 'Read ctx.throttled and ask for a second factor or a CAPTCHA when it is true, or use accountLimit "refuse" or "delay".'));
    } else if (spec?.public && !spec.identity) {
      out.push(diagnostic('LUXEL-W004', at, `The handler of "${ref[1]}" (view "${ref[0]}") signs in, and the view names no identity: only the per-address limit applies, no per-account limit.`, `Add identity: '<the username field>' to views.${ref[0]} in luxel.config.ts.`));
    }
  }
  return out;
}

/** The `views.<key>` → view id table from the generated .luxel/server.ts. */
export function viewRefs(types: string): Map<string, string> {
  const refs = new Map<string, string>();
  for (const m of types.matchAll(/^\s+([A-Za-z_$][\w$]*): viewRef<[^>]+>\("([^"]+)"\)/gm)) refs.set(m[1] as string, m[2] as string);
  return refs;
}

/** The `events.<key>` → [view, event] table from the generated .luxel/server.ts. */
export function eventRefs(types: string): Map<string, readonly [string, string]> {
  const refs = new Map<string, readonly [string, string]>();
  for (const m of types.matchAll(/^\s+([A-Za-z_$][\w$]*): eventRef<[^>]+>\("([^"]+)", "([^"]+)"\)/gm)) refs.set(m[1] as string, [m[2] as string, m[3] as string]);
  return refs;
}

/**
 * Sprint 12.3 (ADR-061): the same three checks for a SCREEN's event handler, on the handler
 * function's own text (the build holds the function and never calls it): LUXEL-E055 (a read that
 * writes), LUXEL-E057 (accountLimit "handler" and a sign-in that never reads ctx.throttled) and
 * LUXEL-W004 (a public sign-in with no identity).
 */
export function checkHandlerText(
  at: { file: string; line: number; column: number },
  view: string,
  event: string,
  text: string,
  spec: { read: boolean; route: { public?: boolean; identity?: string; accountLimit?: string } | undefined },
): Diagnostic[] {
  const out: Diagnostic[] = [];
  const why = spec.read ? readProblem(text) : null;
  if (why) out.push(diagnostic('LUXEL-E055', at, `The handler of "${event}" (view "${view}") is a read (effect: 'read') and ${why}.`, "A read changes nothing: no event id, no idempotency, a read-only connection. If it changes data, make it a write (remove effect: 'read' from its policy)."));
  if (/\bsignIn\s*\(/.test(text)) {
    if (spec.route?.accountLimit === 'handler' && !/\bthrottled\b/.test(text)) {
      out.push(diagnostic('LUXEL-E057', at, `The sign-in handler of "${event}" (view "${view}") never reads ctx.throttled, and the view's accountLimit is "handler": its per-account limit would be gone.`, 'Read ctx.throttled and refuse or ask for a second factor when it is true, or set accountLimit to "refuse" or "delay".'));
    } else if (spec.route?.public && !spec.route.identity) {
      out.push(diagnostic('LUXEL-W004', at, `The handler of "${event}" (view "${view}") signs in, and the view names no identity: only the per-address limit applies, no per-account limit.`, "Add identity: '<the username input>' to the screen's route."));
    }
  }
  return out;
}

/** Sprint 12.3 (ADR-061): LUXEL-E056 for a static SCREEN's load, on the load function's own text. */
export function checkStaticLoadText(at: { file: string; line: number; column: number }, view: string, text: string): Diagnostic[] {
  const found = STATIC_READS.exec(text);
  return found
    ? [diagnostic('LUXEL-E056', at, `The load of the static view "${view}" reads "${found[1]}". A static view is filled once, at start-up, for everyone: there is no session, user, role or scope.`, 'Show only what is the same for everyone, or make the screen non-static (use load instead of staticLoad) to read the session.')]
    : [];
}

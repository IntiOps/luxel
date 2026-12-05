// Development only (Sprint 12.3, D13): the memory session store's rows in files, so that a session
// survives `luxel dev` starting a new host process after a server file changes.
//
// `luxel dev` sets LUXEL_DEV_SESSION_FILE for the host processes it starts (a directory under the
// project's node_modules/.cache/luxel/, which no host serves and no build removes); nothing else does.
// It is honoured only with LUXEL_ENV=development: with any other value the store refuses to be
// created (a production host never reads or writes it).
//
// One file per session, `<hashSessionId(id)>.json`, holding what the store keeps in memory and nothing
// more: the principal and the two times (never an id; the CSRF token is derived from the id and is
// not stored either). Mode 0600 (a file with any other mode is not read), in a directory with mode 0700. The files are trusted like the
// project's own source: whoever can write them can already change the app's code. A file that does
// not parse or has the wrong shape is ignored (that session only), with a warning.
//
// The files, not a process's memory, are what hold the sessions: two host processes use them at the
// same time whenever `luxel dev` replaces one by the next (and when two `luxel dev` run on one
// project). A session's file is written once, when the session is opened (a new file, then a rename
// to its name), and never again; signing out, revoking and expiring REMOVE the file. No process ever
// writes another session's file, so there is no shared state to lock and nothing a slow or paused
// process could write back: a session removed by one process is gone for every other at its next
// operation (each operation of the store looks at the directory first).
import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, type Stats, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { jsonLogger } from './log.js';
import type { SessionPrincipal } from './session-store.js';

export interface KeptSession {
  principal: SessionPrincipal | null;
  createdAt: number;
  expiresAt: number;
}

const FORMAT = 'luxel-dev-session/1';
/** A session's file: a SHA-256 in base64url (what `hashSessionId` returns) and `.json`. */
const FILE = /^([A-Za-z0-9_-]{43})\.json$/;
const STORE_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** The directory `luxel dev` asked for, or null. Throws outside development. */
export function devSessionFile(env: NodeJS.ProcessEnv = process.env): string | null {
  const dir = env['LUXEL_DEV_SESSION_FILE'];
  if (!dir) return null;
  if (env['LUXEL_ENV'] !== 'development') {
    throw new Error('LUXEL_DEV_SESSION_FILE is set by `luxel dev` and works only with LUXEL_ENV=development: unset it. A host outside development keeps no session file.');
  }
  return dir;
}

/** The session directories in use by a memory store of this process: no two stores share one. */
const claimed = new Set<string>();

/**
 * The files of one memory store, or null outside `luxel dev`. Two stores never share sessions: the
 * one store without a `name` uses `default`; an app with several memory stores names them (their
 * order of creation is not an identity: an edit can change it), and a name is used by one store.
 * `release` (the store's close) frees the name.
 */
export function devSessionsFor(name: string | undefined, env: NodeJS.ProcessEnv = process.env): (DevSessions & { release(): void }) | null {
  const dir = devSessionFile(env);
  if (!dir) return null;
  if (name !== undefined && !STORE_NAME.test(name)) throw new Error('createMemorySessionStore: `name` is 1 to 32 characters of a-z, 0-9 and "-"');
  const key = name === undefined ? 'default' : `named-${name}`;
  if (claimed.has(key)) {
    throw new Error(
      name === undefined
        ? 'luxel dev: this app creates more than one memory session store. Under `luxel dev` each keeps its sessions in its own files and needs a name for that: createMemorySessionStore({ name: "admin" }).'
        : `createMemorySessionStore: the name "${name}" is already used by another memory session store of this process`,
    );
  }
  claimed.add(key);
  let held = true;
  return {
    ...openDevSessions(join(dir, key)),
    // Once: a store closed twice must not free the name for a store created in between.
    release() {
      if (held) claimed.delete(key);
      held = false;
    },
  };
}

/** What the store's clock and lifetimes give: any finite number (a lifetime may be fractional). */
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const isText = (value: unknown): value is string => typeof value === 'string';

function principalOf(value: unknown): SessionPrincipal | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { userId, roles, displayName, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length || !isText(userId)) return undefined;
  if (roles !== undefined && !(Array.isArray(roles) && roles.every(isText))) return undefined;
  if (displayName !== undefined && !isText(displayName)) return undefined;
  return Object.freeze({ userId, ...(roles ? { roles: Object.freeze([...(roles as string[])]) } : {}), ...(displayName ? { displayName } : {}) });
}

/** A regular file with mode exactly 0600 (where the platform has modes): the only kind that can be a session. */
const isSessionFile = (stat: Stats | undefined): stat is Stats => stat !== undefined && stat.isFile() && (process.platform === 'win32' || (stat.mode & 0o777) === 0o600);
const signatureOf = (stat: Stats) => `${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
// Never through a link, and never waiting for a writer (a pipe): what was opened is then checked.
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/**
 * One session's file. `gone`: removed meanwhile (by another process); `skipped`: not a regular
 * 0600 file (never read); `ignored`: why its contents are not trusted. `signature`: of the file
 * that was read (the checks and the read are on one open file, not on two lookups of its name).
 */
export function readDevSession(file: string): { row?: KeptSession; signature?: string; gone?: true; skipped?: true; ignored?: string } {
  let text: string;
  let signature: string;
  let fd: number | undefined;
  try {
    fd = openSync(file, OPEN_FLAGS);
    const stat = fstatSync(fd);
    if (!isSessionFile(stat)) return { skipped: true };
    signature = signatureOf(stat);
    // Bytes that are not UTF-8 are a defect, not characters to replace.
    text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(fd));
  } catch (error) {
    if (error instanceof TypeError) return { ignored: 'is not UTF-8' };
    const code = (error as NodeJS.ErrnoException).code;
    // ELOOP: the name is a link (O_NOFOLLOW).
    return code === 'ENOENT' ? { gone: true } : code === 'ELOOP' ? { skipped: true } : { ignored: `cannot be read (${code ?? 'error'})` };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ignored: 'is not JSON' };
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return { ignored: 'has the wrong shape' };
  const { format, principal: kept, createdAt, expiresAt, ...rest } = data as Record<string, unknown>;
  const principal = principalOf(kept);
  if (format !== FORMAT || Object.keys(rest).length || principal === undefined || !isTime(createdAt) || !isTime(expiresAt) || expiresAt < createdAt) return { ignored: 'has the wrong shape' };
  return { row: { principal, createdAt, expiresAt }, signature };
}

export interface DevSessions {
  /**
   * The sessions on disk now: `present` has every hash with a valid file; `added` the rows of those
   * the caller does not hold (`has`) or whose file is not the one this process last read or wrote,
   * oldest first. Expired files are removed (`expired`: how many); a defective one, or anything that
   * is not a regular file, is not in `present` (so a row the caller holds for it is dropped).
   */
  look(now: number, has: (hash: string) => boolean): { present: Set<string>; added: [string, KeptSession][]; expired: number; moved: boolean };
  /** Writes a new session's file: a new temporary file with mode 0600, then a rename to its name. */
  add(hash: string, row: KeptSession): void;
  /** Removes a session's file, whatever is in it (no error if another process already did). */
  remove(hash: string): void;
}

/** A defective session file is reported by its code alone (its name is the session's store key). */
const ignoredFile = (): void => jsonLogger('warn', 'luxel.dev.session-file', { code: 'LUXEL-L001' });

export function openDevSessions(dir: string, warn: () => void = ignoredFile): DevSessions {
  const fileOf = (hash: string) => join(dir, `${hash}.json`);
  const warned = new Set<string>();
  /** Per session, the file this process last read or wrote (a file is written once: anything else is not Luxel's). */
  const known = new Map<string, string>();
  /**
   * Null: no file, not a regular file (a link, a pipe, a directory: never opened), or a file whose
   * mode is not exactly 0600 (where the platform has modes): never a session.
   */
  const signature = (hash: string): string | null | undefined => {
    const stat = lstatSync(fileOf(hash), { throwIfNoEntry: false });
    // Undefined: the name was listed and is gone (another host removed it meanwhile).
    if (stat === undefined) return undefined;
    return isSessionFile(stat) ? signatureOf(stat) : null;
  };
  return {
    look(now, has) {
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { present: new Set(), added: [], expired: 0, moved: false };
        throw error;
      }
      const present = new Set<string>();
      const added: [string, KeptSession][] = [];
      let expired = 0;
      // A file that was listed and then was not there: another host is changing the directory right now.
      let moved = false;
      for (const name of names) {
        const hash = FILE.exec(name)?.[1];
        if (!hash) continue;
        const current = signature(hash);
        if (current === undefined) moved = true;
        if (current === null || current === undefined) continue;
        if (has(hash) && known.get(hash) === current) {
          present.add(hash);
          continue;
        }
        const read = readDevSession(fileOf(hash));
        if (read.row && read.row.expiresAt > now) {
          known.set(hash, read.signature as string);
          warned.delete(hash);
          present.add(hash);
          added.push([hash, read.row]);
        } else if (read.row) {
          // Expired: not a session whether or not the file can be removed (a directory made read-only).
          try {
            rmSync(fileOf(hash), { force: true });
            expired++;
          } catch {
            // left where it is; it is read, and found expired, again
          }
        } else if (read.gone) {
          moved = true;
        } else if (read.ignored && !warned.has(hash)) {
          warned.add(hash);
          warn();
        }
      }
      for (const hash of known.keys()) if (!present.has(hash)) known.delete(hash);
      added.sort(([, x], [, y]) => x.createdAt - y.createdAt);
      return { present, added, expired, moved };
    },
    add(hash, row) {
      // JSON has no Infinity or NaN: the file would not be read back.
      if (!isTime(row.createdAt) || !isTime(row.expiresAt)) throw new Error("luxel dev: a session with a time that is not a finite number cannot be kept in a session file (check the store's lifetimes)");
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const next = join(dir, `${randomBytes(8).toString('hex')}.tmp`);
      try {
        writeFileSync(next, JSON.stringify({ format: FORMAT, principal: row.principal, createdAt: row.createdAt, expiresAt: row.expiresAt }), { mode: 0o600, flag: 'wx' });
        // The mode asked for above is cut by the process's umask: set it.
        chmodSync(next, 0o600);
        renameSync(next, fileOf(hash));
        // Nothing is remembered about the file here: the next look reads it, like any file it has not read.
      } catch (error) {
        rmSync(next, { force: true });
        throw error;
      }
    },
    remove(hash) {
      known.delete(hash);
      try {
        rmSync(fileOf(hash), { force: true });
      } catch (error) {
        // Something that is not a file (a directory under that name) was never a session: nothing to remove.
        if (lstatSync(fileOf(hash), { throwIfNoEntry: false })?.isFile() !== false) throw error;
      }
    },
  };
}

// Sprint 12.3, D13: the memory session store's development files (dev-session-file.ts).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { devSessionFile, readDevSession } from '../src/dev-session-file.js';
import { createMemorySessionStore, csrfFor, hashSessionId, newSessionId, type MemorySessionStoreOptions, type SessionStore } from '../src/session-store.js';

let tmp = '';
/** The directory `luxel dev` names. */
let dir = '';
const saved = { file: process.env['LUXEL_DEV_SESSION_FILE'], env: process.env['LUXEL_ENV'] };
const set = (name: string, value: string | undefined) => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};
const development = () => {
  process.env['LUXEL_ENV'] = 'development';
  process.env['LUXEL_DEV_SESSION_FILE'] = dir;
};
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'luxel-dev-sessions-'));
  dir = join(tmp, 'cache', 'dev-sessions');
});
/** Every store a test creates is closed after it, also when the test fails (a store keeps its name until it is closed). */
const opened: SessionStore[] = [];
const make = (options?: MemorySessionStoreOptions) => {
  const store = createMemorySessionStore(options);
  opened.push(store);
  return store;
};
afterEach(async () => {
  for (const store of opened.splice(0)) await store.close?.();
  set('LUXEL_DEV_SESSION_FILE', saved.file);
  set('LUXEL_ENV', saved.env);
  rmSync(tmp, { recursive: true, force: true });
});

/**
 * The store of "the app" as each host process creates it. In one test process, a store closed and
 * created again with the same name stands for the same store in the next host process (the last
 * tests use real processes).
 */
const appStore = (options: MemorySessionStoreOptions = {}) => make({ name: 'app', ...options });
const files = () => (existsSync(join(dir, 'named-app')) ? readdirSync(join(dir, 'named-app')).sort() : []);
const fileOf = (id: string) => join(dir, 'named-app', `${hashSessionId(id)}.json`);
const user = { userId: 'u1', roles: ['admin', 'reader'], displayName: 'Valeria Quispe' };

test('D13: a session opened by one store resolves in the next one (same id, principal, CSRF token, times)', async () => {
  development();
  const first = appStore();
  const anonymous = await first.createAnonymous();
  const signedIn = await first.rotate(anonymous.id, user);
  const visitor = await first.createAnonymous();
  await first.close?.();

  const second = appStore();
  const again = await second.resolve(signedIn.id);
  assert.deepEqual(again, signedIn);
  assert.equal(again?.csrfToken, csrfFor(signedIn.id));
  assert.deepEqual(await second.resolve(visitor.id), visitor);
  // Rotation state: the id the sign-in replaced does not come back.
  assert.equal(await second.resolve(anonymous.id), null);
  await second.close?.();
});

test('D13: one file per session, named by the hash; never an id or a CSRF token; file mode 0600, directory 0700; no temporary file left', async () => {
  development();
  const store = appStore();
  const session = await store.rotate(null, user);
  const second = await store.rotate(null, { userId: 'u2' });
  await store.close?.();
  assert.deepEqual(files(), [`${hashSessionId(session.id)}.json`, `${hashSessionId(second.id)}.json`].sort());
  const everything = files().map((name) => name + readFileSync(join(dir, 'named-app', name), 'utf8')).join('\n');
  for (const s of [session, second]) {
    assert.ok(!everything.includes(s.id), 'the session id is not in a file or a file name');
    assert.ok(!everything.includes(s.csrfToken), 'the CSRF token is not in a file or a file name');
  }
  assert.deepEqual(readDevSession(fileOf(session.id)).row, { principal: user, createdAt: session.createdAt, expiresAt: session.expiresAt });
  if (process.platform !== 'win32') {
    for (const name of files()) assert.equal(statSync(join(dir, 'named-app', name)).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, 'named-app')).mode & 0o777, 0o700);
  }
});

test('D13: sign-out, revocation and expiry remove the session and its file', async () => {
  development();
  let clock = 1_000_000;
  const options = { now: () => clock, lifetimes: { authenticatedMs: 1000, anonymousMs: 1000 } };
  const first = appStore(options);
  const out = await first.rotate(null, user);
  const revoked = await first.rotate(null, { userId: 'u2' });
  const expiring = await first.rotate(null, { userId: 'u3' });
  const kept = await first.rotate(null, { userId: 'u4' });
  await first.logout(out.id);
  assert.equal(await first.revokeUser('u2'), 1);
  await first.close?.();
  assert.deepEqual(files(), [`${hashSessionId(expiring.id)}.json`, `${hashSessionId(kept.id)}.json`].sort());

  const second = appStore(options);
  assert.equal(await second.resolve(out.id), null);
  assert.equal(await second.resolve(revoked.id), null);
  assert.ok(await second.resolve(kept.id));
  await second.close?.();

  // Expired files are removed when the directory is looked at, and an explicit purge counts them.
  clock += 5000;
  const third = appStore(options);
  assert.equal(await third.purgeExpired(clock), 2, 'the two sessions that expired while no host held them');
  assert.equal(await third.purgeExpired(clock), 0);
  assert.equal(await third.resolve(expiring.id), null);
  assert.equal(await third.resolve(kept.id), null);
  assert.deepEqual(files(), []);
  await third.close?.();
});

test('D13: a file that does not parse or has the wrong shape is not trusted (that session only), with one warning', async () => {
  development();
  const store = appStore();
  const session = await store.rotate(null, user);
  const other = await store.rotate(null, { userId: 'u2' });
  await store.close?.();
  const good = JSON.parse(readFileSync(fileOf(session.id), 'utf8')) as Record<string, unknown>;
  // The user id's first character replaced by a byte no UTF-8 text holds.
  const notUtf8 = Buffer.from(JSON.stringify(good));
  notUtf8[notUtf8.indexOf('u1')] = 0xff;
  const stderr = process.stderr.write;
  const capture = (into: string[]) => {
    process.stderr.write = ((chunk: string | Uint8Array) => {
      into.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
  };
  const cases: [string, string | Buffer][] = [
    ['not JSON', '{'],
    ['another format', JSON.stringify({ ...good, format: 'x' })],
    ['an unknown field', JSON.stringify({ ...good, admin: true })],
    ['an unknown field in the principal', JSON.stringify({ ...good, principal: { userId: 'u9', admin: true } })],
    ['a time that is not a number', JSON.stringify({ ...good, expiresAt: '9999999999999' })],
    ['no expiry', JSON.stringify({ ...good, expiresAt: undefined })],
    ['a principal without a user', JSON.stringify({ ...good, principal: { roles: ['admin'] } })],
    ['a list', JSON.stringify([good])],
    ['an expiry before its creation', JSON.stringify({ ...good, createdAt: 3000, expiresAt: 2000 })],
    ['a byte that is not UTF-8 inside a text', notUtf8],
  ];
  try {
    for (const [name, text] of cases) {
      const warnings: string[] = [];
      capture(warnings);
      writeFileSync(fileOf(session.id), text);
      const next = appStore();
      assert.equal(await next.resolve(session.id), null, `${name}: the file is not trusted`);
      assert.equal(await next.resolve(session.id), null);
      assert.ok(await next.resolve(other.id), `${name}: the other session is not affected`);
      assert.equal(warnings.length, 1, `${name}: one warning`);
      assert.match(warnings[0] as string, /^\{"ts":"[^"]+","level":"warn","msg":"luxel.dev.session-file","code":"LUXEL-L001"\}\n$/, `${name}: a code, never the file name`);
      await next.close?.();
    }
    // The same in a host that is running and holds the session in memory: the file is what counts.
    capture([]);
    writeFileSync(fileOf(session.id), JSON.stringify(good));
    const live = appStore();
    assert.ok(await live.resolve(session.id), 'valid again: trusted again');
    writeFileSync(fileOf(session.id), '{');
    assert.equal(await live.resolve(session.id), null, 'a running host stops trusting a session whose file became defective');
    writeFileSync(fileOf(session.id), JSON.stringify({ ...good, principal: { userId: 'someone-else' } }));
    assert.equal((await live.resolve(session.id))?.principal?.userId, 'someone-else', 'and reads a changed file again instead of answering from memory');
    writeFileSync(fileOf(session.id), JSON.stringify(good));
    await live.close?.();
    // A file that others may read or write is not a session, whatever it says (and says nothing: no warning).
    if (process.platform !== 'win32') {
      const strict = appStore();
      assert.ok(await strict.resolve(session.id));
      for (const mode of [0o644, 0o660, 0o604, 0o700, 0o400, 0o200]) {
        chmodSync(fileOf(session.id), mode);
        assert.equal(await strict.resolve(session.id), null, `mode ${mode.toString(8)}: not trusted`);
      }
      chmodSync(fileOf(session.id), 0o600);
      assert.ok(await strict.resolve(session.id));
      await strict.close?.();
    }
    // Signing out a session whose file is not trusted still removes the file: a repair cannot bring it back.
    writeFileSync(fileOf(session.id), '{');
    const closing = appStore();
    await closing.logout(session.id);
    assert.equal(existsSync(fileOf(session.id)), false, 'signed out: the defective file is gone');
    await closing.close?.();
    writeFileSync(fileOf(session.id), JSON.stringify(good));
    // Something that is not a regular file under a session's name is never opened (a pipe would block the host).
    if (process.platform !== 'win32') {
      const pipe = join(dir, 'named-app', `${'B'.repeat(43)}.json`);
      assert.equal(spawnSync('mkfifo', [pipe]).status, 0);
      symlinkSync(fileOf(session.id), join(dir, 'named-app', `${'C'.repeat(43)}.json`));
      const careful = appStore();
      assert.ok(await careful.resolve(other.id), 'the store answers with a pipe in its directory');
      assert.equal(readdirSync(join(dir, 'named-app')).length, 4, 'and leaves what is not its own where it is');
      await careful.close?.();
      rmSync(pipe);
      rmSync(join(dir, 'named-app', `${'C'.repeat(43)}.json`));
    }
    // A file whose name is not a session hash is not read at all.
    const warnings: string[] = [];
    capture(warnings);
    writeFileSync(join(dir, 'named-app', 'admin.json'), JSON.stringify(good));
    writeFileSync(join(dir, 'named-app', `${'A'.repeat(43)}.json.bak`), JSON.stringify(good));
    const next = appStore();
    assert.ok(await next.resolve(other.id));
    assert.equal(warnings.length, 0, 'files that are not session files are not read, so nothing is reported');
    await next.close?.();
  } finally {
    process.stderr.write = stderr;
  }
});

test('D13: outside development nothing is read or written, and the variable alone makes the store refuse', async () => {
  // No variable (luxel-host as it starts): no file.
  delete process.env['LUXEL_DEV_SESSION_FILE'];
  process.env['LUXEL_ENV'] = 'production';
  const plain = appStore();
  await plain.rotate(null, user);
  await plain.close?.();
  assert.equal(existsSync(dir), false);

  // The variable with production, with another value, or with none: refused, nothing written.
  for (const env of ['production', 'staging', undefined]) {
    set('LUXEL_ENV', env);
    process.env['LUXEL_DEV_SESSION_FILE'] = dir;
    assert.throws(() => devSessionFile(), /only with LUXEL_ENV=development/);
    assert.throws(() => appStore(), /only with LUXEL_ENV=development/);
    assert.throws(() => make(), /only with LUXEL_ENV=development/);
    assert.throws(() => make({ name: 'admin' }), /only with LUXEL_ENV=development/);
    assert.equal(existsSync(dir), false);
  }
});

const STORE_MODULE = `file://${fileURLToPath(new URL('../src/session-store.js', import.meta.url))}`;

/** Another host process with the app's store: it runs one store call per line it is sent and answers with the result. */
function otherHost() {
  const script = `
    const { createMemorySessionStore } = await import(${JSON.stringify(STORE_MODULE)});
    const store = createMemorySessionStore({ name: 'app' });
    const lines = (await import('node:readline')).createInterface({ input: process.stdin });
    console.log('"ready"');
    for await (const line of lines) {
      const [method, ...args] = JSON.parse(line);
      try { console.log(JSON.stringify((await store[method](...args)) ?? null)); } catch (error) { console.log(JSON.stringify({ error: String(error) })); }
    }
    await store.close();`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, LUXEL_ENV: 'development', LUXEL_DEV_SESSION_FILE: dir } });
  const answers = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const answer = async () => JSON.parse((await answers.next()).value as string) as unknown;
  return {
    ready: answer,
    async call(method: string, ...args: unknown[]) {
      child.stdin.write(`${JSON.stringify([method, ...args])}\n`);
      return answer();
    },
    /** Ends the process (once; a second call waits for nothing). */
    async end() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.stdin.end();
      await once(child, 'exit');
    },
  };
}

test('D13: two host processes on the same files (the old host and the new one): a sign-out or a revocation in one holds in the other at once, also while the other does nothing', async () => {
  development();
  const a = appStore();
  const session = await a.rotate(null, user);
  const other = await a.rotate(null, { userId: 'u2' });
  const b = otherHost();
  try {
    assert.equal(await b.ready(), 'ready');
    assert.equal(((await b.call('resolve', session.id)) as { id: string }).id, session.id, 'B holds the session');
    assert.ok(await b.call('resolve', other.id));
    // A signs the session out. B, which has it in memory, writes (a new session) before anything else:
    // nothing B writes can bring the session back, because B only ever writes its own new files.
    await a.logout(session.id);
    const visitor = (await b.call('createAnonymous')) as { id: string };
    assert.equal(await b.call('resolve', session.id), null, 'signed out in A: refused by B');
    assert.equal(existsSync(fileOf(session.id)), false);
    // B is not asked anything (as if paused): A's revocation does not wait for it and is on disk.
    assert.equal(await a.revokeUser('u2'), 1);
    assert.equal(existsSync(fileOf(other.id)), false, 'revoked: the file is gone without any word from B');
    assert.equal(await b.call('resolve', other.id), null, 'and B refuses it when it runs again');
    assert.ok(await a.resolve(visitor.id), "A sees B's new session");
    // And the other way: B revokes, A refuses.
    const third = await a.rotate(null, { userId: 'u3' });
    assert.equal(await b.call('revokeUser', 'u3'), 1);
    assert.equal(await a.resolve(third.id), null);
    await a.close?.();
    await b.end();
    const c = appStore();
    assert.equal(await c.resolve(session.id), null, 'and nothing comes back after a restart');
    assert.equal(await c.resolve(other.id), null);
    assert.ok(await c.resolve(visitor.id));
    await c.close?.();
  } finally {
    await b.end();
  }
});

test('D13: a failed write fails the operation and leaves no session; the next operation starts from the files', async () => {
  development();
  // A time JSON cannot hold: refused when written, whoever runs the test.
  const endless = appStore({ lifetimes: { authenticatedMs: Number.POSITIVE_INFINITY } });
  const plain = await endless.createAnonymous();
  await assert.rejects(endless.rotate(null, { userId: 'u6' }), /not a finite number/);
  assert.equal(await endless.revokeUser('u6'), 0, 'the session that could not be written does not exist in the store either');
  // A sign-in whose file cannot be written leaves the session it would have replaced as it was.
  await assert.rejects(endless.rotate(plain.id, { userId: 'u6' }), /not a finite number/);
  assert.deepEqual(await endless.resolve(plain.id), plain, 'the previous session is still there');
  assert.deepEqual(files(), [`${hashSessionId(plain.id)}.json`]);
  await endless.close?.();

  // A directory that cannot be written (not as root, not on Windows): sign-in and sign-out fail, and
  // the session is where the files say.
  if (process.platform === 'win32' || process.getuid?.() === 0) return;
  const store = appStore();
  const session = await store.rotate(null, user);
  chmodSync(join(dir, 'named-app'), 0o500);
  try {
    await assert.rejects(store.rotate(null, { userId: 'u7' }));
    await assert.rejects(store.logout(session.id));
  } finally {
    chmodSync(join(dir, 'named-app'), 0o700);
  }
  assert.ok(await store.resolve(session.id), 'the sign-out did not happen: the file is there and the store says so');
  assert.equal(await store.revokeUser('u7'), 0);
  await store.logout(session.id);
  assert.equal(await store.resolve(session.id), null, 'the retry signs out');
  await store.close?.();
});

test('D13: what the store can write, it can read back (empty and long texts in a principal, fractional times)', async () => {
  development();
  const odd = { userId: '', roles: ['', 'r'.repeat(5000)], displayName: 'x'.repeat(5000) };
  const store = appStore({ lifetimes: { authenticatedMs: 1500.5 } });
  const session = await store.rotate(null, odd);
  assert.ok(!Number.isInteger(session.expiresAt), 'a fractional expiry');
  const plain = await store.rotate(null, user);
  await store.close?.();
  const next = appStore();
  assert.deepEqual(await next.resolve(session.id), session);
  assert.deepEqual(await next.resolve(plain.id), plain);
  await next.close?.();
});

test('D13: two memory stores never share sessions: one unnamed store per process, a name is used by one store; a store given its own map (tests) uses no file', async () => {
  development();
  const one = make();
  assert.throws(() => make(), /more than one memory session store.*needs a name/s, 'a second unnamed store is refused: their order is not an identity');
  const admin = make({ name: 'admin' });
  assert.throws(() => make({ name: 'admin' }), /already used by another memory session store/);
  assert.throws(() => make({ name: '../x' }), /`name` is/);
  const session = await one.rotate(null, user);
  assert.equal(await admin.resolve(session.id), null, 'another store of the app does not know the session');
  assert.equal(await admin.revokeUser('u1'), 0, 'and cannot revoke it');
  assert.ok(await one.resolve(session.id));
  await one.close?.();
  await admin.close?.();
  // Closed: the identity is free again (the next host process, or the next test).
  const again = make();
  assert.ok(await again.resolve(session.id));
  // Closing the old store a second time does not free the name the new one holds.
  await one.close?.();
  assert.throws(() => make(), /more than one memory session store/);
  await again.close?.();

  const before = readdirSync(dir).sort();
  assert.deepEqual(before, ['default'], 'a store that never opened a session wrote nothing');
  const mapped = make({ map: new Map() });
  await mapped.rotate(null, user);
  await mapped.close?.();
  assert.deepEqual(readdirSync(dir).sort(), before);
  assert.equal(readdirSync(join(dir, 'default')).length, 1);
});

test("D13: in a new process, the app's stores (one unnamed, one named, created in either order) find their own sessions", () => {
  // The real restart: each run is a process that creates two stores, as an app's bindings would;
  // the second run creates them in the opposite order (an edit moved a line).
  const script = `
    const { createMemorySessionStore } = await import(${JSON.stringify(STORE_MODULE)});
    const [, order, userId, adminId] = process.argv.slice(1);
    let users, admins;
    if (order === 'users-first') { users = createMemorySessionStore(); admins = createMemorySessionStore({ name: 'admin' }); }
    else { admins = createMemorySessionStore({ name: 'admin' }); users = createMemorySessionStore(); }
    if (!userId) {
      const u = await users.rotate(null, { userId: 'u1' }); const a = await admins.rotate(null, { userId: 'root' });
      console.log(JSON.stringify([u.id, a.id]));
    } else {
      const seen = [await users.resolve(userId), await admins.resolve(adminId), await users.resolve(adminId), await admins.resolve(userId)];
      console.log(JSON.stringify(seen.map((s) => s?.principal?.userId ?? null)));
    }
    await users.close(); await admins.close();`;
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script, '--', ...args], { encoding: 'utf8', env: { ...process.env, LUXEL_ENV: 'development', LUXEL_DEV_SESSION_FILE: dir } });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout) as (string | null)[];
  };
  const [userId, adminId] = run('x', 'users-first') as [string, string];
  assert.deepEqual(run('x', 'users-first', userId, adminId), ['u1', 'root', null, null]);
  assert.deepEqual(run('x', 'admins-first', userId, adminId), ['u1', 'root', null, null], 'the order of creation does not decide whose sessions a store reads');
});

test('D13: a sign-in at capacity replaces its own session and signs nobody else out; an explicit purge uses its own cutoff', async () => {
  development();
  let clock = 1000;
  const store = appStore({ now: () => clock, maxSessions: 2, lifetimes: { authenticatedMs: 500, anonymousMs: 500 } });
  const a = await store.rotate(null, { userId: 'a' });
  clock += 10;
  const b = await store.rotate(null, { userId: 'b' });
  const again = await store.rotate(b.id, { userId: 'b' });
  assert.ok(await store.resolve(a.id), 'the other user is still signed in');
  assert.equal(await store.resolve(b.id), null);
  assert.ok(await store.resolve(again.id));
  assert.equal(files().length, 2);
  // A cold store, the clock past both expiries: a purge with an earlier cutoff removes nothing.
  await store.close?.();
  clock = 5000;
  const cold = appStore({ now: () => clock, maxSessions: 2 });
  assert.equal(await cold.purgeExpired(1200), 0);
  assert.equal(files().length, 2, 'the files are still there');
  assert.equal(await cold.purgeExpired(1505), 1, 'the one that expired by then');
  assert.equal(await cold.purgeExpired(), 1);
  assert.deepEqual(files(), []);  // A sign-in whose file cannot be written evicts nobody, also at capacity.
  clock = 6000;
  const full = appStore({ now: () => clock, maxSessions: 1, name: 'full' });
  const only = await full.rotate(null, { userId: 'a' });
  await full.close?.();
  const failing = appStore({ now: () => clock, maxSessions: 1, name: 'full', lifetimes: { authenticatedMs: Infinity, anonymousMs: 1000 } });
  await assert.rejects(failing.rotate(null, { userId: 'b' }), /not a finite number/);
  assert.ok(await failing.resolve(only.id), 'the session that was there is still there');
  // A directory under the previous session's name was never a session: the sign-in that replaces it works.
  const dirs = appStore({ now: () => clock, name: 'dirs' });
  const old = await dirs.rotate(null, { userId: 'c' });
  const oldFile = join(dir, 'named-dirs', `${hashSessionId(old.id)}.json`);
  rmSync(oldFile);
  mkdirSync(oldFile);
  const next = await dirs.rotate(old.id, { userId: 'c' });
  assert.ok(await dirs.resolve(next.id));
  assert.equal(await dirs.resolve(old.id), null);
  assert.equal(readdirSync(join(dir, 'named-dirs')).length, 2, 'the new session file and the directory, nothing else');
  // A file that now holds a signed-in session is not evicted as an anonymous one.
  const mixed = appStore({ now: () => clock, name: 'mixed', maxAnonymousSessions: 1 });
  const visitor = await mixed.createAnonymous();
  const visitorFile = join(dir, 'named-mixed', `${hashSessionId(visitor.id)}.json`);
  writeFileSync(visitorFile, JSON.stringify({ format: 'luxel-dev-session/1', principal: { userId: 'd' }, createdAt: clock, expiresAt: clock + 60_000 }));
  assert.equal((await mixed.resolve(visitor.id))?.principal?.userId, 'd');
  await mixed.createAnonymous();
  assert.ok(await mixed.resolve(visitor.id), 'an anonymous visit did not evict the signed-in session');
  // The file's mode does not depend on the process's umask.
  if (process.platform !== 'win32') {
    const before = process.umask(0o277);
    try {
      const masked = await failing.createAnonymous();
      assert.ok(await failing.resolve(masked.id), 'written and read back with a umask that removes the owner write bit');
    } finally {
      process.umask(before);
    }
  }
});

test('D13: a revocation that overlaps another host replacing the session revokes the replacement too', async () => {
  development();
  const store = appStore();
  const first = await store.rotate(null, { userId: 'u9' });
  const other = await store.rotate(null, { userId: 'someone-else' });
  const folder = join(dir, 'named-app');
  const replacement = join(folder, `${'R'.repeat(43)}.json`);
  // The other host, acting between this host's listing of the directory and its reading of the files:
  // it replaces the user's session (the new file is written, the old one removed), as a sign-in does.
  const real = fs.readdirSync;
  let pending = true;
  fs.readdirSync = ((...args: Parameters<typeof real>) => {
    const names = real(...args);
    if (pending && args[0] === folder) {
      pending = false;
      writeFileSync(replacement, readFileSync(fileOf(first.id)), { mode: 0o600 });
      rmSync(fileOf(first.id));
    }
    return names;
  }) as typeof real;
  syncBuiltinESMExports();
  try {
    assert.equal(await store.revokeUser('u9'), 1, 'the replacement was revoked');
  } finally {
    fs.readdirSync = real;
    syncBuiltinESMExports();
  }
  assert.equal(pending, false, 'the other host did act during the listing');
  assert.equal(existsSync(replacement), false);
  assert.deepEqual(files(), [`${hashSessionId(other.id)}.json`]);
});

test('D13: an expired file that cannot be removed does not stop the store', async (t) => {
  if (process.getuid?.() === 0) return t.skip('root removes files from a read-only directory: this half needs a non-root user');
  development();
  let clock = 1000;
  const first = appStore({ now: () => clock, lifetimes: { authenticatedMs: 100, anonymousMs: 100 } });
  await first.rotate(null, { userId: 'short' });
  await first.close?.();
  const long = appStore({ now: () => clock });
  const live = await long.rotate(null, { userId: 'long' });
  await long.close?.();
  clock += 1000;
  chmodSync(join(dir, 'named-app'), 0o500);
  try {
    const cold = appStore({ now: () => clock });
    assert.ok(await cold.resolve(live.id), 'the live session resolves');
    assert.equal(files().length, 2, 'the expired file is still there');
  } finally {
    chmodSync(join(dir, 'named-app'), 0o700);
  }
});

// Found in the r3 fix round (E6 under `luxel dev`): a provisional session (opened for a request under gateway identity,
// ADR-065 §24) has no file until it is confirmed. The look at the files that starts every operation took "no file" for
// "another process removed it" and dropped the row, so under `luxel dev` no provisional session could ever be confirmed.
test('D13 x M-OPEN: a provisional session is not dropped by the look at the files; it gets its file when confirmed, and one that is not confirmed ends at its deadline', async () => {
  development();
  let clock = 1_000_000;
  const store = appStore({ now: () => clock });
  const confirm = store.confirm as (id: string) => Promise<boolean>;
  const opened = await store.rotate(null, user, { id: newSessionId(), pendingUntil: clock + 30_000 });
  assert.deepEqual(files(), [], 'no file before the confirmation');
  assert.ok(await store.resolve(opened.id, { provisional: true }), 'its own request resolves it after another operation looked at the files');
  assert.equal(await store.resolve(opened.id), null, 'nobody else does before it is confirmed');
  assert.equal(await confirm(opened.id), true, 'confirmed');
  assert.deepEqual(files(), [`${hashSessionId(opened.id)}.json`], 'its file, written at the confirmation');
  assert.equal((await store.resolve(opened.id))?.principal?.userId, user.userId);
  // Control: a provisional session never confirmed still ends at its deadline, and has no file.
  const late = await store.rotate(null, user, { id: newSessionId(), pendingUntil: clock + 30_000 });
  clock += 30_000;
  assert.equal(await confirm(late.id), false, 'past its deadline: not confirmed');
  assert.equal(await store.resolve(late.id, { provisional: true }), null);
  assert.deepEqual(files(), [`${hashSessionId(opened.id)}.json`]);
});

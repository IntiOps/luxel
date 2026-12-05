// Sprint 12.6, item E6 (GAPS: "the confirmed orphan session"; ADR-065 §24, M-OPEN): a session opened for a request
// under gateway-jwt (provisional, with a delivery deadline) that the store confirmed but that was never read after that
// confirmation (its id was delivered to nobody: luxel-host reads it once more after confirm before the head of the
// response that delivers it, and that read never came) is removed by the store's expiry sweep `unusedMs` after its
// delivery deadline (30 minutes by default), instead of staying until its ordinary expiry (8 hours for a signed-in
// session). A session read after its confirmation (delivered) is never removed by that sweep, also when its cookie does
// not come back for longer than that bound. The memory store here; the PostgreSQL store in
// tests/sessions/pg-orphan-sweep.test.mjs.
import assert from 'node:assert/strict';
import fs, { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createMemorySessionStore, hashSessionId, newSessionId } from '../src/session-store.js';

const DELIVERY_MS = 30_000;
const DEFAULT_UNUSED_MS = 30 * 60_000;
type Row = { principal: { userId: string } | null; createdAt: number; expiresAt: number };

test('E6 (memory): a confirmed session never read after its confirmation is removed by the sweep 30 minutes after its delivery deadline; controls: a delivered one stays while its cookie has not come back yet, and one swept no earlier', async () => {
  const clock = { now: 5_000_000 };
  const rows = new Map<string, Row>();
  const store = createMemorySessionStore({ map: rows, now: () => clock.now });
  const confirm = store.confirm as (id: string) => Promise<boolean>;
  const orphan = newSessionId();
  const delivered = newSessionId();
  for (const id of [orphan, delivered]) {
    await store.rotate(null, { userId: `u-${id.slice(0, 4)}` }, { id, pendingUntil: clock.now + DELIVERY_MS });
    // The request that opened it reads it (its own read, before the confirmation) and the store confirms it.
    assert.ok(await store.resolve(id, { provisional: true }));
    assert.equal(await confirm(id), true);
  }
  // The delivered session: the check after confirm (luxel-host's read before the head that delivers its cookie). The
  // orphan's request was refused before that read (its confirmation's answer was lost, the client left, ...).
  assert.ok(await store.resolve(delivered, { provisional: true }), 'the opener reads it again after the confirmation');
  const deadline = clock.now + DELIVERY_MS;
  clock.now = deadline + DEFAULT_UNUSED_MS - 1;
  await store.purgeExpired();
  assert.ok(rows.has(hashSessionId(orphan)), 'not swept before the bound');
  clock.now = deadline + DEFAULT_UNUSED_MS;
  const purged = await store.purgeExpired();
  assert.equal(purged, 1, 'the unused confirmed session is swept at the bound');
  assert.ok(!rows.has(hashSessionId(orphan)), 'its row is gone');
  assert.equal(await store.resolve(orphan), null);
  assert.ok(rows.has(hashSessionId(delivered)), 'control: a delivered session is not swept');
  // Its cookie has not come back yet: the user is still reading the page, hours later (its expiry is 8 hours).
  clock.now = deadline + 7 * 3_600_000;
  assert.equal(await store.purgeExpired(), 0);
  assert.ok(rows.has(hashSessionId(delivered)), 'control: still not swept before its ordinary expiry');
  assert.equal((await store.resolve(delivered))?.principal?.userId, `u-${delivered.slice(0, 4)}`, 'and its first return request is served');
  await store.close?.();
});

test('E6 (memory): the bound is the store option unusedMs; an ordinary open (no delivery deadline) is never swept for being unused', async () => {
  const clock = { now: 6_000_000 };
  const rows = new Map<string, Row>();
  const options = { map: rows, now: () => clock.now, unusedMs: 60_000 };
  const store = createMemorySessionStore(options);
  const orphan = newSessionId();
  await store.createAnonymous({ id: orphan, pendingUntil: clock.now + DELIVERY_MS });
  assert.equal(await (store.confirm as (id: string) => Promise<boolean>)(orphan), true);
  const ordinary = (await store.createAnonymous()).id;
  clock.now += DELIVERY_MS + 60_000;
  assert.equal(await store.purgeExpired(), 1);
  assert.ok(!rows.has(hashSessionId(orphan)), 'swept at its delivery deadline plus unusedMs');
  assert.ok(rows.has(hashSessionId(ordinary)), 'control: a session opened without a delivery deadline is not');
  const invalid = { map: new Map<string, Row>(), unusedMs: 0 };
  assert.throws(() => createMemorySessionStore(invalid), /unusedMs/);
  await store.close?.();
});

// r2 review, minor 3: under `luxel dev` (session files), a sweep whose removal of the orphan's file fails keeps the
// unused mark, so the next sweep (which takes the file in again) retries it, instead of the file coming back without a
// mark and the orphan staying until its ordinary expiry. The failure is injected in `rmSync` (as root a read-only
// directory does not stop a removal).
test('E6 (memory, luxel dev): a sweep whose removal of the orphan\'s session file fails keeps its mark; the next sweep removes it', async () => {
  const saved = { file: process.env['LUXEL_DEV_SESSION_FILE'], env: process.env['LUXEL_ENV'] };
  const tmp = mkdtempSync(join(tmpdir(), 'luxel-orphan-sweep-'));
  process.env['LUXEL_ENV'] = 'development';
  process.env['LUXEL_DEV_SESSION_FILE'] = join(tmp, 'dev-sessions');
  const clock = { now: 7_000_000 };
  const store = createMemorySessionStore({ name: 'orphan-retry', now: () => clock.now, unusedMs: 60_000 });
  const real = fs.rmSync;
  try {
    const orphan = newSessionId();
    await store.rotate(null, { userId: 'u-orphan' }, { id: orphan, pendingUntil: clock.now + DELIVERY_MS });
    assert.equal(await (store.confirm as (id: string) => Promise<boolean>)(orphan), true);
    const file = join(tmp, 'dev-sessions', 'named-orphan-retry', `${hashSessionId(orphan)}.json`);
    assert.ok(existsSync(file), 'its file was written at the confirmation');
    clock.now += DELIVERY_MS + 60_000;
    let refused = 0;
    fs.rmSync = ((path: fs.PathLike, options?: fs.RmOptions) => {
      if (String(path) === file) {
        refused += 1;
        throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      }
      return real(path, options);
    }) as typeof fs.rmSync;
    syncBuiltinESMExports();
    try {
      assert.equal(await store.purgeExpired(), 0, 'the removal failed: nothing counted');
    } finally {
      fs.rmSync = real;
      syncBuiltinESMExports();
    }
    assert.ok(refused >= 1 && existsSync(file), 'the file is still there');
    assert.equal(await store.purgeExpired(), 1, 'the next sweep retries it and removes it');
    assert.equal(existsSync(file), false, 'its file is gone');
    assert.equal(await store.resolve(orphan), null);
  } finally {
    fs.rmSync = real;
    syncBuiltinESMExports();
    await store.close?.();
    rmSync(tmp, { recursive: true, force: true });
    for (const [name, value] of [['LUXEL_DEV_SESSION_FILE', saved.file], ['LUXEL_ENV', saved.env]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

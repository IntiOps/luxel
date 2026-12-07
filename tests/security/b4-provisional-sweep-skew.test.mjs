// 0.2.0-beta.1, gate item B4 (GAPS: "S13.5, E4 x E6 review r3", the provisional-row sweep; ADR-065 §25), on the
// PostgreSQL store's statements without a database: the hosts that share the session table each prove their clock within
// the clock margin M of the database's (E4), so two of them may differ by up to 2M. A provisional row (opened for a
// request under gateway-jwt, its cookie not delivered yet) may be confirmed by its opener until its deadline P by the
// OPENER's clock; the sweep (purgeExpired) runs with whichever host's clock calls it. Before the fix the sweep deleted an
// unconfirmed row once the SWEEPER's clock passed P, so a sweeper ahead of the opener (within the margin) could take a
// row the opener was about to confirm: the sign-in was refused (fail closed; availability only).
//
// Here two stores share one table through a fake pool that EVALUATES the WHERE clause the store sends (a small
// evaluator of the SQL subset the store uses, with SQL's three-valued logic), so the test judges the statement's
// meaning, not its text. The opener's clock is T, the sweeper's T + d for d in [-2M, 2M]. Required: the sweeper never
// removes the unconfirmed row before the opener's confirmation cutoff; the opener's confirmation then succeeds; a row
// whose cutoff plus twice the margin has passed by the sweeper's clock IS swept (and kept 1 ms before); a confirmation
// after its own cutoff is still refused; a row written by 0.2.0-alpha.1 (no purge deadline) is still swept, and never
// before the bound that release gave it. The real database: tests/sessions/pg-provisional-sweep-skew.test.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hashSessionId, newSessionId } from '../../packages/gateway/dist/src/index.js';
import { createPgSessionStore } from '../../packages/postgres/dist/src/index.js';

const MARGIN_MS = 5_000;
const DELIVERY_MS = 30_000;
const UNUSED_MS = 60_000;
const T0 = 1_900_000_000_000;

/** Tokens of the WHERE subset the store uses: identifiers, $n, numbers, ( ) , and the comparison operators. */
function tokenize(text) {
  const tokens = [];
  const re = /\s*(<=|>=|<>|[()<>=,]|\$\d+|\d+|[A-Za-z_][A-Za-z0-9_]*)/y;
  const source = text.replace(/::bigint/g, '');
  let at = 0;
  while (at < source.length) {
    if (/^\s*$/.test(source.slice(at))) break;
    re.lastIndex = at;
    const m = re.exec(source);
    if (!m) throw new Error(`fake pg: cannot read the clause at "${source.slice(at, at + 30)}"`);
    tokens.push(m[1]);
    at = re.lastIndex;
  }
  return tokens;
}

/** Evaluates a WHERE clause against a row with SQL's three-valued logic (null: unknown). */
function evaluate(clause, row, values) {
  const tokens = tokenize(clause);
  let i = 0;
  const peek = () => tokens[i];
  const take = (expected) => {
    const token = tokens[i++];
    if (expected !== undefined && token?.toUpperCase() !== expected) throw new Error(`fake pg: expected ${expected}, got ${token}`);
    return token;
  };
  const value = () => {
    const token = take();
    if (token.toUpperCase() === 'COALESCE') {
      take('(');
      const items = [value()];
      while (peek() === ',') {
        take(',');
        items.push(value());
      }
      take(')');
      return items.find((item) => item !== null && item !== undefined) ?? null;
    }
    if (token.startsWith('$')) return values[Number(token.slice(1)) - 1] ?? null;
    if (/^\d+$/.test(token)) return Number(token);
    if (!(token in row)) throw new Error(`fake pg: the row has no column ${token}`);
    return row[token] ?? null;
  };
  const factor = () => {
    if (peek()?.toUpperCase() === 'NOT') {
      take();
      const inner = factor();
      return inner === null ? null : !inner;
    }
    if (peek() === '(') {
      take('(');
      const inner = expr();
      take(')');
      return inner;
    }
    const left = value();
    const op = peek();
    if (op?.toUpperCase() === 'IS') {
      take();
      if (peek()?.toUpperCase() === 'NOT') {
        take();
        take('NULL');
        return left !== null;
      }
      take('NULL');
      return left === null;
    }
    // A bare boolean column (`abandoned`).
    if (!['<=', '>=', '<', '>', '=', '<>'].includes(op)) return left;
    take();
    const right = value();
    if (left === null || right === null) return null;
    const [a, b] = typeof left === 'string' || typeof right === 'string' ? [String(left), String(right)] : [Number(left), Number(right)];
    return { '<=': a <= b, '>=': a >= b, '<': a < b, '>': a > b, '=': a === b, '<>': a !== b }[op];
  };
  const term = () => {
    const parts = [factor()];
    while (peek()?.toUpperCase() === 'AND') {
      take();
      parts.push(factor());
    }
    return parts.includes(false) ? false : parts.includes(null) ? null : true;
  };
  const expr = () => {
    const parts = [term()];
    while (peek()?.toUpperCase() === 'OR') {
      take();
      parts.push(term());
    }
    return parts.includes(true) ? true : parts.includes(null) ? null : false;
  };
  const result = expr();
  if (i !== tokens.length) throw new Error(`fake pg: unread tokens ${tokens.slice(i).join(' ')}`);
  return result;
}

/**
 * A fake pg pool holding one session table. It knows the columns of the table as the store's migration declares them
 * (a column the migration adds is there; one it does not add is not), reads the INSERT's column list and values, and
 * evaluates every WHERE clause of a SELECT, UPDATE or DELETE on the table.
 */
function fakePg({ legacyColumns } = {}) {
  const rows = new Map();
  let columns = legacyColumns ? new Set(legacyColumns) : null;
  const statements = [];
  const pool = {
    async query(text, values = []) {
      const sql = text.replace(/\s+/g, ' ').trim();
      statements.push(sql);
      if (/^SELECT pg_advisory/.test(sql)) return { rows: [], rowCount: 0 };
      if (/^CREATE TABLE IF NOT EXISTS/.test(sql)) {
        // The migration: the columns it creates or adds to the session table (the first table it names).
        const created = /^CREATE TABLE IF NOT EXISTS (\S+) \(([^;]*?)\);/.exec(sql);
        const table = created[1];
        columns ??= new Set(created[2].split(',').map((part) => part.trim().split(' ')[0]));
        for (const m of sql.matchAll(new RegExp(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS (\\w+)`, 'g'))) columns.add(m[1]);
        for (const row of rows.values()) for (const column of columns) if (!(column in row)) row[column] = column === 'abandoned' ? false : null;
        return { rows: [], rowCount: 0 };
      }
      const insert = /^WITH gone AS \(DELETE FROM \S+ WHERE id_hash = \$7\) INSERT INTO \S+ \(([^)]*)\) SELECT (.*?) WHERE \$9::bigint IS NULL OR EXISTS/.exec(sql);
      if (insert) {
        assert.equal(values[8], null, 'fake pg: no conditional open in this file');
        if (values[6]) rows.delete(values[6]);
        const names = insert[1].split(',').map((name) => name.trim());
        const sources = insert[2].split(',').map((source) => Number(/\$(\d+)/.exec(source)[1]) - 1);
        const row = Object.fromEntries([...columns].map((column) => [column, column === 'abandoned' ? false : null]));
        names.forEach((name, k) => {
          if (!columns.has(name)) throw new Error(`fake pg: column "${name}" of relation does not exist`);
          row[name] = values[sources[k]] ?? null;
        });
        if (rows.has(row.id_hash)) throw Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' });
        rows.set(row.id_hash, row);
        return { rows: [], rowCount: 1 };
      }
      const select = /^SELECT \* FROM \S+ WHERE (.*)$/.exec(sql);
      if (select) {
        const found = [...rows.values()].filter((row) => evaluate(select[1], row, values) === true);
        return { rows: found, rowCount: found.length };
      }
      const update = /^UPDATE \S+ SET ((?:\w+ = NULL(?:, )?)+) WHERE (.*?)( RETURNING \*)?$/.exec(sql);
      if (update) {
        const set = update[1].split(',').map((part) => part.trim().split(' ')[0]);
        const hit = [...rows.values()].filter((row) => evaluate(update[2], row, values) === true);
        for (const row of hit) for (const column of set) row[column] = null;
        return { rows: update[3] ? hit : [], rowCount: hit.length };
      }
      if (/^DELETE FROM \S+_revocation r WHERE/.test(sql)) return { rows: [], rowCount: 0 };
      const remove = /^DELETE FROM \S+ WHERE (.*)$/.exec(sql);
      if (remove) {
        let count = 0;
        for (const [hash, row] of rows) if (evaluate(remove[1], row, values) === true) count += Number(rows.delete(hash));
        return { rows: [], rowCount: count };
      }
      throw new Error(`fake pg: unexpected statement ${sql.slice(0, 90)}`);
    },
    connect: async () => ({ query: (t, v) => pool.query(t, v), release() {} }),
  };
  return { pool, rows, statements };
}

/** Two hosts on one table: the opener (clock T) and the sweeper (clock T + offset), both stores of this package. */
function twoHosts(offsetMs, fake = fakePg()) {
  const clock = { now: T0 };
  const opener = createPgSessionStore({ pool: fake.pool, now: () => clock.now, unusedMs: UNUSED_MS });
  const sweeper = createPgSessionStore({ pool: fake.pool, now: () => clock.now + offsetMs, unusedMs: UNUSED_MS });
  return { ...fake, clock, opener, sweeper, has: (id) => fake.rows.has(hashSessionId(id)) };
}

test('the evaluator of the fake pool: three-valued logic, COALESCE and casts as PostgreSQL reads them', () => {
  const row = { a: 5, b: null, c: null, flag: false };
  assert.equal(evaluate('a <= $1', row, [5]), true);
  assert.equal(evaluate('b <= $1', row, [5]), null, 'a comparison with NULL is unknown');
  assert.equal(evaluate('b <= $1 OR a <= $1', row, [5]), true);
  assert.equal(evaluate('b <= $1 AND a <= $1', row, [5]), null);
  assert.equal(evaluate('COALESCE(b, c, a) <= $1', row, [4]), false);
  assert.equal(evaluate('(b IS NOT NULL AND COALESCE(c, a) <= $1)', row, [9]), false);
  assert.equal(evaluate('a > $1::bigint AND NOT flag AND (b IS NULL OR b > $1)', row, [4]), true);
});

for (const offsetMs of [2 * MARGIN_MS, 2 * MARGIN_MS - 1, MARGIN_MS, 1, 0, -MARGIN_MS, -2 * MARGIN_MS]) {
  const label = offsetMs >= 0 ? `${offsetMs} ms ahead of` : `${-offsetMs} ms behind`;
  test(`B4 (PostgreSQL statements): a sweeper ${label} the opener (hosts within the margin) never removes an unconfirmed provisional row before the opener's confirmation cutoff; the opener's confirmation succeeds`, async () => {
    const h = twoHosts(offsetMs);
    const id = newSessionId();
    const deadline = T0 + DELIVERY_MS;
    await h.opener.rotate(null, { userId: 'u-skew' }, { id, pendingUntil: deadline, clockMarginMs: MARGIN_MS });
    // The sweeper runs at every moment up to the opener's last one before its cutoff (the opener's clock at P - 1).
    for (const at of [T0, deadline - MARGIN_MS, deadline - 1]) {
      h.clock.now = at;
      assert.equal(await h.sweeper.purgeExpired(), 0, `nothing swept with the opener at P${at - deadline} ms`);
      assert.ok(h.has(id), 'the unconfirmed row is still there');
    }
    assert.equal(await h.opener.confirm(id), true, 'the opener confirms it before its cutoff (its clock)');
    assert.ok(await h.opener.resolve(id), 'confirmed: an ordinary read returns it');
    // A confirmed row is never taken by the provisional clause, whatever its purge deadline: only its unused mark (E6),
    // its expiry or a revocation end it. The read above cleared the unused mark.
    h.clock.now = deadline + 2 * MARGIN_MS + UNUSED_MS + 3_600_000 - offsetMs;
    assert.equal(await h.sweeper.purgeExpired(), 0, 'a delivered session is not swept');
    assert.ok(h.has(id));
  });
}

test('B4 (PostgreSQL statements), control: an unconfirmed row is swept once the sweeper\'s clock has passed its cutoff plus twice the margin, and kept 1 ms before; an open given no margin keeps its deadline as the purge bound', async () => {
  const h = twoHosts(2 * MARGIN_MS);
  const id = newSessionId();
  const deadline = T0 + DELIVERY_MS;
  await h.opener.rotate(null, { userId: 'u-never' }, { id, pendingUntil: deadline, clockMarginMs: MARGIN_MS });
  // The sweeper's clock is the opener's plus 2M: its clock reads P + 2M when the opener's reads P.
  h.clock.now = deadline - 1;
  assert.equal(await h.sweeper.purgeExpired(), 0, 'kept 1 ms before the purge deadline (sweeper\'s clock P + 2M - 1)');
  h.clock.now = deadline;
  assert.equal(await h.sweeper.purgeExpired(), 1, 'swept at it');
  assert.equal(h.has(id), false);
  // A sweeper on the opener's own clock takes it at the same bound, P + 2M by its clock.
  const same = twoHosts(0);
  const other = newSessionId();
  await same.opener.rotate(null, { userId: 'u-never-2' }, { id: other, pendingUntil: deadline, clockMarginMs: MARGIN_MS });
  same.clock.now = deadline + 2 * MARGIN_MS - 1;
  assert.equal(await same.sweeper.purgeExpired(), 0);
  same.clock.now = deadline + 2 * MARGIN_MS;
  assert.equal(await same.sweeper.purgeExpired(), 1);
  // No margin given (a store used without luxel-host's margin): the purge deadline is the deadline itself.
  const plain = newSessionId();
  same.clock.now = T0;
  await same.opener.rotate(null, { userId: 'u-plain' }, { id: plain, pendingUntil: deadline });
  same.clock.now = deadline - 1;
  assert.equal(await same.sweeper.purgeExpired(), 0);
  same.clock.now = deadline;
  assert.equal(await same.sweeper.purgeExpired(), 1);
});

test('B4 (PostgreSQL statements): a confirmation after its own cutoff is still refused (fail closed), even while the row waits for its purge deadline', async () => {
  const h = twoHosts(-2 * MARGIN_MS);
  const id = newSessionId();
  const deadline = T0 + DELIVERY_MS;
  await h.opener.rotate(null, { userId: 'u-late' }, { id, pendingUntil: deadline, clockMarginMs: MARGIN_MS });
  h.clock.now = deadline;
  assert.equal(await h.sweeper.purgeExpired(), 0, 'the sweeper (behind) has not passed the purge deadline');
  assert.ok(h.has(id), 'the row is still there');
  assert.equal(await h.opener.confirm(id), false, 'a confirmation at its cutoff (opener\'s clock) is refused');
  assert.equal(await h.opener.resolve(id, { provisional: true }), null, 'and its own request no longer reads it');
  assert.equal(await h.opener.resolve(id), null, 'nor does anyone else');
  h.clock.now = deadline + 2 * MARGIN_MS + 2 * MARGIN_MS;
  assert.equal(await h.sweeper.purgeExpired(), 1, 'then swept at its purge deadline by the sweeper\'s clock');
});

test('B4 (PostgreSQL statements, schema compatibility): rows written by 0.2.0-alpha.1 (no purge deadline column) are swept safely after the migration adds it: an unconfirmed one at its unused mark (its deadline plus twice the margin plus unusedMs), never at its deadline; one with neither column at its deadline', async () => {
  // The table as 0.2.0-alpha.1 left it: every column up to unused_until, none after.
  const alpha = ['id_hash', 'user_id', 'roles', 'display_name', 'created_at', 'expires_at', 'identity_key', 'abandoned', 'pending_until', 'unused_until'];
  const fake = fakePg({ legacyColumns: alpha });
  const deadline = T0 + DELIVERY_MS;
  const legacy = newSessionId();
  const older = newSessionId();
  // The rows 0.2.0-alpha.1 wrote for a provisional open with a margin (unused_until = P + 2M + unusedMs), and one with a
  // deadline and no unused mark (no release wrote one; the fallback bounds it all the same).
  fake.rows.set(hashSessionId(legacy), { id_hash: hashSessionId(legacy), user_id: 'u-alpha', roles: null, display_name: null, created_at: T0, expires_at: T0 + 8 * 3_600_000, identity_key: null, abandoned: false, pending_until: deadline, unused_until: deadline + 2 * MARGIN_MS + UNUSED_MS });
  fake.rows.set(hashSessionId(older), { id_hash: hashSessionId(older), user_id: 'u-older', roles: null, display_name: null, created_at: T0, expires_at: T0 + 8 * 3_600_000, identity_key: null, abandoned: false, pending_until: deadline, unused_until: null });
  const h = twoHosts(2 * MARGIN_MS, fake);
  // The sweeper ahead by 2M: its clock reads P when the opener's reads P - 2M (the alpha.1 opener could still confirm).
  h.clock.now = deadline - 2 * MARGIN_MS;
  assert.equal(await h.sweeper.purgeExpired(), 1, 'only the row with neither bound is swept at its deadline');
  assert.ok(h.has(legacy), 'the alpha.1 row is not swept at its deadline');
  assert.equal(h.has(older), false);
  assert.ok(fake.statements.some((sql) => /ADD COLUMN IF NOT EXISTS pending_purge_at bigint/.test(sql)), 'the migration adds the column in place');
  assert.equal(h.rows.get(hashSessionId(legacy)).pending_purge_at, null, 'and leaves it NULL on the old row');
  assert.equal(await h.opener.confirm(legacy), true, 'its opener can still confirm it before its cutoff');
  // Unconfirmed alpha.1 rows: swept at the unused mark by the sweeper's clock, kept 1 ms before.
  const stale = newSessionId();
  fake.rows.set(hashSessionId(stale), { id_hash: hashSessionId(stale), user_id: 'u-alpha-2', roles: null, display_name: null, created_at: T0, expires_at: T0 + 8 * 3_600_000, identity_key: null, abandoned: false, pending_until: deadline, unused_until: deadline + 2 * MARGIN_MS + UNUSED_MS, pending_purge_at: null });
  h.clock.now = deadline + UNUSED_MS - 1;
  assert.equal(await h.sweeper.purgeExpired(), 0, 'kept 1 ms before its unused mark (sweeper\'s clock)');
  h.clock.now = deadline + UNUSED_MS;
  assert.equal(await h.sweeper.purgeExpired(), 2, 'swept at it, with the confirmed but never read alpha.1 row (E6)');
  assert.equal(h.has(stale), false);
});

test('B4 (PostgreSQL statements): a row confirmed by a host that clears only pending_until (0.2.0-alpha.1 during a rolling upgrade) is never taken by its stale purge deadline', async () => {
  const h = twoHosts(0);
  const id = newSessionId();
  const deadline = T0 + DELIVERY_MS;
  await h.opener.rotate(null, { userId: 'u-mixed' }, { id, pendingUntil: deadline, clockMarginMs: MARGIN_MS });
  // alpha.1's confirmation statement is this package's (it clears pending_until only); confirm through it.
  assert.equal(await h.opener.confirm(id), true);
  assert.equal(h.rows.get(hashSessionId(id)).pending_purge_at, deadline + 2 * MARGIN_MS, 'the purge deadline is left as written');
  h.clock.now = deadline + 2 * MARGIN_MS + UNUSED_MS - 1;
  assert.equal(await h.sweeper.purgeExpired(), 0, 'not swept by it (pending_until is NULL)');
  assert.ok(h.has(id));
});

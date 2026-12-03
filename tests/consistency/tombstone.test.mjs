// H-TOMBSTONE (Sprint 9, docs/criteria-phase2a.md; ADR-043): annulments and corrections reach
// clients that hold older versions exactly.
//
// A writer, the whole time: books, annuls and corrects movements of the demo user (ledgerOps, one
// statement each, the way the corrections view and the bench do). Readers: four dashboard pages
// opened at different moments, refreshed in turn (READS refreshes in all), some left stale for many
// writes. Each client applies every answer to its own copy of the page (the recent list's keys in
// order, the KPI values), exactly as the browser's modules would: removals, inserts after a key,
// replacements and sets. After each answer, the copy is compared with the truth AT THE ANSWER'S
// VERSION, computed in PostgreSQL from the rows: the five most recent movements created by then and
// not annulled by then, and the month's income, spending, net and count over the same rows.
// An annulled movement shown, an old value, or a mix of two versions fails the test.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { decodeEventAnswer, PROTOCOL_VERSION } from '@luxel-framework/protocol';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { loginLuxel } from '../../examples/bench/luxel-login.mjs';
import { ensureLedger, LEDGER_MONTH_START, LEDGER_TODAY, ledgerOps } from '../../examples/shared/server/ledger.mjs';

const EXAMPLES = join(import.meta.dirname, '..', '..', 'examples');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const READS = Number(process.env.TOMBSTONE_READS ?? 10_000);
const SCHEMA = `s9tomb_${randomBytes(3).toString('hex')}`;
const PORT = 9890 + Math.floor(Math.random() * 60);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const USER = 'usr-1001';
const manifest = JSON.parse(readFileSync(join(EXAMPLES, '03-luxel', 'manifests', 'dashboard.json'), 'utf8'));
const view = { viewId: 'dashboard', zones: new Set(manifest.zones.map((z) => z.zoneId)), addresses: manifest.addresses, texts: manifest.texts };
const results = { reads: READS, schema: SCHEMA };
let host;
let pool;

before(async () => {
  host = spawn(process.execPath, ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'], {
    cwd: EXAMPLES,
    env: { ...process.env, PORT: String(PORT), DATABASE_URL, LUXEL_PG_SCHEMA: SCHEMA, LUXEL_PG_POOL: '6', LUXEL_VIEW_KEYS: `t:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', LOGIN_LATENCY_MS: '0', LUXEL_RATE_CAPACITY: '100000', LUXEL_RATE_REFILL: '100000' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 200; i += 1) {
    try {
      if ((await fetch(`${ORIGIN}/healthz`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  pool = new pg.Pool({ connectionString: DATABASE_URL, max: 4, options: `-c search_path=${SCHEMA}` });
  await pool.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);
  await ensureLedger(pool);
});

after(async () => {
  host?.kill('SIGKILL');
  await pool?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`).catch(() => {});
  await pool?.end();
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(join(import.meta.dirname, '.results', 'tombstone.json'), `${JSON.stringify(results, null, 2)}\n`);
});

/** The truth at version v, from the rows: what any page at v must show. */
async function truthAt(v) {
  const { rows } = await pool.query(
    `WITH vis AS (
       SELECT id, booked_on, amount_cents FROM luxel_ledger
       WHERE user_id = $1 AND created_version <= $2 AND (voided_version IS NULL OR voided_version > $2)
     )
     SELECT coalesce((SELECT json_agg('mv-' || id ORDER BY booked_on DESC, id DESC) FROM (SELECT id, booked_on FROM vis ORDER BY booked_on DESC, id DESC LIMIT 5) r), '[]'::json) AS recent,
            coalesce((SELECT sum(amount_cents) FILTER (WHERE amount_cents > 0) FROM vis WHERE booked_on BETWEEN $3::date AND $4::date), 0)::bigint AS income,
            coalesce((SELECT -sum(amount_cents) FILTER (WHERE amount_cents < 0) FROM vis WHERE booked_on BETWEEN $3::date AND $4::date), 0)::bigint AS spend,
            coalesce((SELECT sum(amount_cents) FROM vis WHERE booked_on BETWEEN $3::date AND $4::date), 0)::bigint AS net,
            (SELECT count(*) FROM vis WHERE booked_on BETWEEN $3::date AND $4::date)::int AS n`,
    [USER, v, LEDGER_MONTH_START, LEDGER_TODAY],
  );
  const r = rows[0];
  return { recent: r.recent, income: Number(r.income), spend: Number(r.spend), net: Number(r.net), count: r.n };
}

/** Cents from a formatted money text (the host formats; the test only reads digits and the sign). */
const cents = (text) => {
  const digits = String(text).replace(/[^0-9]/g, '');
  return (String(text).includes('-') || String(text).includes('−') ? -1 : 1) * Number(digits);
};
const countOf = (text) => Number(/^[^0-9]*([0-9][0-9,.  ]*)/.exec(String(text))?.[1].replace(/[^0-9]/g, '') ?? Number.NaN);
const textOf = (state) => (Array.isArray(state?.text) ? state.text.join('') : (state?.text ?? ''));

/** A client: a dashboard page at some version, updated only by the answers it receives. */
async function openClient(cookie) {
  const response = await fetch(`${ORIGIN}/_luxel/view/dashboard`, { headers: { Cookie: cookie } });
  const state = await response.json();
  const zones = state.zones;
  return {
    cookie,
    csrf: response.headers.get('x-luxel-csrf'),
    token: state.viewToken,
    version: state.stateVersion,
    recent: (zones.recent.items ?? []).map((i) => i.key),
    kpi: { income: textOf(zones.income), spend: textOf(zones.spend), net: textOf(zones.net), caption: textOf(zones.caption) },
  };
}

async function refresh(client) {
  const eventId = randomBytes(16).toString('base64url');
  const response = await fetch(`${ORIGIN}/_luxel/event`, {
    method: 'POST',
    headers: { Origin: ORIGIN, Cookie: client.cookie, 'X-CSRF-Token': client.csrf, Avt: client.token, 'Content-Type': 'application/json' },
    // Sprint 11 (VSA 0.9, ADR-050): the refresh is a read: no event id on the wire.
    body: JSON.stringify([PROTOCOL_VERSION, 'dashboard', 0, client.version, []]),
  });
  const decoded = decodeEventAnswer(view, JSON.parse(await response.text()), eventId);
  assert.ok(decoded.ok && decoded.value.kind === 'success', `refresh answered ${response.status}`);
  const answer = decoded.value.response;
  for (const op of answer.delta.ops) {
    if (op.zoneId === 'recent') {
      const at = (after) => (after === '' ? 0 : client.recent.indexOf(after) + 1);
      if (op.op === 'remove') client.recent.splice(client.recent.indexOf(op.key), 1);
      else if (op.op === 'insert') client.recent.splice(at(op.after), 0, op.key);
      else if (op.op === 'move') {
        client.recent.splice(client.recent.indexOf(op.key), 1);
        client.recent.splice(at(op.after), 0, op.key);
      } else if (op.op === 'set') client.recent = (op.state.items ?? []).map((i) => i.key);
    } else if (op.op === 'set' && op.zoneId in client.kpi) client.kpi[op.zoneId] = textOf(op.state);
  }
  client.version = answer.stateVersion;
  if (answer.viewToken) client.token = answer.viewToken;
  return answer.delta.ops.length;
}

test(`H-TOMBSTONE: ${READS} refreshes of dashboards at older versions while a writer annuls and corrects`, async () => {
  const cookie = await loginLuxel(ORIGIN);
  let writing = true;
  const writes = { booked: 0, annulled: 0, corrected: 0 };
  const writer = (async () => {
    let i = 0;
    while (writing) {
      const latest = await ledgerOps.latest(pool, USER);
      const pick = latest.rows[i % Math.max(1, latest.rows.length)];
      const step = i % 3;
      if (step === 0) {
        await ledgerOps.record(pool, USER, { description: `Escritor ${i}`, category: i % 2 ? 'Ocio' : 'Ingresos', amountCents: (i % 2 ? -1 : 1) * (1_000 + i) });
        writes.booked += 1;
      } else if (step === 1 && pick) {
        if (await ledgerOps.void(pool, USER, pick.id)) writes.annulled += 1;
      } else if (pick) {
        if (await ledgerOps.correct(pool, USER, pick.id, { amountCents: Math.sign(pick.amountCents) * (2_000 + i) })) writes.corrected += 1;
      }
      i += 1;
      await new Promise((r) => setTimeout(r, 2));
    }
  })();
  const clients = [];
  const mismatches = [];
  let opsTotal = 0;
  let annulledSeenStale = 0;
  let done = 0;
  for (let n = 0; done < READS; n += 1) {
    // A new client now and then (a page opened at a newer version); the first ones stay stale long.
    if (clients.length < 4 && n % 50 === 0) clients.push(await openClient(cookie));
    // Older clients refresh less often: client k refreshes every 2^k-th turn.
    const k = n % clients.length;
    const client = clients[k];
    if (k > 0 && n % (1 << k) !== 0) continue;
    const behind = client.version;
    opsTotal += await refresh(client);
    done += 1;
    const truth = await truthAt(client.version);
    const shown = { recent: client.recent, income: cents(client.kpi.income), spend: cents(client.kpi.spend), net: cents(client.kpi.net), count: countOf(client.kpi.caption) };
    if (JSON.stringify(shown) !== JSON.stringify(truth)) mismatches.push({ n, client: k, from: behind, at: client.version, shown, truth });
    if (mismatches.length > 5) break;
    if (behind < client.version) annulledSeenStale += 1;
  }
  writing = false;
  await writer;
  Object.assign(results, { writes, refreshesWithChanges: annulledSeenStale, ops: opsTotal, mismatches: mismatches.length, firstMismatches: mismatches.slice(0, 3), refreshes: done });
  assert.equal(mismatches.length, 0, JSON.stringify(mismatches.slice(0, 2)));
  assert.ok(writes.annulled > 50 && writes.corrected > 50, `the writer annulled and corrected (${JSON.stringify(writes)})`);
});

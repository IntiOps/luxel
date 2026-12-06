// 0.2.0-beta.1, gate item B3 (GAPS row "S13.5, E4 x E6 review r3"; ADR-065 §13 bounds table): the response gate's
// final read (the store's read of the session after its confirmation, before the head of the response that delivers
// its cookie) is BOUNDED by the session's delivery cutoff (LUXEL_OPEN_DELIVERY_MS), the same single cutoff the gate
// already judges the answers by. A final read that stalls past it is the generic 503, written once the session was
// ended (the bounded undo), never a late 200 and never a cookie; the store is told the remaining time
// (`resolve(id, { provisional: true, timeoutMs })`) so a store that can stop a waiting call does; the late answer is
// ignored.
//
// The real luxel-host (the fixture app built with identity.mode "gateway-jwt") on the memory store, watched with
// watchSessionStore (the one wrapper luxel-host admits), with short bounds. The PostgreSQL row-lock case is in
// tests/sessions/pg-final-read-cutoff.test.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createMemorySessionStore, startHost, watchSessionStore } from '@luxel-framework/gateway';
import { jwk, makeKeys, send, sessionCookieOf, signJwt, startJwksServer } from './hosts/identity-kit.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-b3-final-read');
const ISS = 'https://sso.example.test/realms/b3';
/** The delivery cutoff (LUXEL_OPEN_DELIVERY_MS), the clock margin and the confirmation's wait of this host. */
const DELIVERY_MS = 1_000;
const MARGIN_MS = 200;
const CONFIRM_MS = 300;
/** How late a refused answer may come after the cutoff (scheduling, the undo's acknowledged abandon). */
const TOLERANCE_MS = 400;
/** How long a stalled final read is held before the test lets it answer (well past the cutoff). */
const STALL_MS = DELIVERY_MS + 2_000;
const keys = makeKeys();
const nowSeconds = () => Math.floor(Date.now() / 1000);
const token = (sub) => signJwt({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1' }, { iss: ISS, sub, aud: 'account', azp: 'luxel-b3', iat: nowSeconds() - 5, exp: nowSeconds() + 3600 }, keys.rsa.privateKey);
const NAV = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const REGISTRY = Symbol.for('luxel.test.b3-final-read');
const handedOver = [];
globalThis[REGISTRY] = { take: () => handedOver.shift() };
const BINDINGS = `
import { createRateLimiter } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
export const sessionStore = globalThis[Symbol.for('luxel.test.b3-final-read')]?.take();
export const identityPrincipal = (claims) => ({ userId: 'kc-' + claims.sub, roles: ['user'] });
export const rateLimiter = createRateLimiter({ capacity: 100000, refillPerSecond: 100000 });
export const eventStore = createMemoryEventStore();
export const formatMoney = (cents) => String(cents);
export const scopes = { contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids) };
`;

const env = {};
let jwks;
let host;
let origin;
let inner;
/** Every call of a request: { op, id, at, options }; `final` marks the read after that session's confirmation. */
const calls = [];
const confirmed = new Set();
/** What the next final read does before the store answers it (once). */
let atFinalRead = null;

before(async () => {
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_ENV', 'LUXEL_STREAM', 'LUXEL_OPEN_CONFIRM_MS', 'LUXEL_OPEN_DELIVERY_MS', 'LUXEL_OPEN_CLOCK_MARGIN_MS']) {
    env[key] = process.env[key];
    delete process.env[key];
  }
  process.env.LUXEL_VIEW_KEYS = `b3:${Buffer.alloc(32, 33).toString('base64')}`;
  process.env.LUXEL_GATEWAY_LOG = '0';
  Object.assign(process.env, { LUXEL_OPEN_DELIVERY_MS: String(DELIVERY_MS), LUXEL_OPEN_CLOCK_MARGIN_MS: String(MARGIN_MS), LUXEL_OPEN_CONFIRM_MS: String(CONFIRM_MS) });
  jwks = await startJwksServer([jwk(keys.rsa.publicKey, 'rsa-1')]);
  mkdirSync(TMP, { recursive: true });
  const app = mkdtempSync(join(TMP, 'app-'));
  cpSync(FIXTURE, app, { recursive: true });
  const configTs = join(app, 'luxel.config.ts');
  writeFileSync(configTs, readFileSync(configTs, 'utf8').replace("  home: '/dom/contacts',", `  home: '/dom/contacts',\n  identity: { mode: 'gateway-jwt', issuer: '${ISS}', audience: 'account', authorizedParty: 'luxel-b3', jwksUrl: 'http://127.0.0.1:9/jwks' },`));
  writeFileSync(join(app, 'server', 'bindings.mjs'), BINDINGS);
  const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: app, encoding: 'utf8' });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  const built = JSON.parse(readFileSync(join(app, 'luxel.config.json'), 'utf8'));
  writeFileSync(join(app, 'luxel.config.json'), JSON.stringify({ ...built, identity: { ...built.identity, jwksUrl: jwks.url, jwksMinRefreshSeconds: 1 } }));
  inner = createMemorySessionStore({ map: new Map() });
  const store = watchSessionStore(inner, {
    async before(call) {
      const { method: op, args } = call;
      if (op === 'purgeExpired' || op === 'close') return;
      const id = op === 'rotate' ? args[2]?.id : op === 'createAnonymous' ? args[0]?.id : args[0];
      const final = op === 'resolve' && args[1]?.provisional === true && confirmed.has(id);
      calls.push({ op, id, at: Date.now(), options: op === 'resolve' ? args[1] : undefined, final });
      if (final && atFinalRead) {
        const act = atFinalRead;
        atFinalRead = null;
        await act();
      }
    },
    after(call, value) {
      if (call.method === 'confirm' && value === true) confirmed.add(call.args[0]);
    },
  });
  handedOver.push(store);
  host = await startHost(join(app, 'luxel.config.json'), 0);
  origin = `http://127.0.0.1:${host.port}`;
});
after(async () => {
  await host?.close();
  await jwks?.close();
  delete globalThis[REGISTRY];
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(TMP, { recursive: true, force: true });
});

/** A sign-in (a valid token, no cookie): the gate opens a session; what the store saw for it, and when. */
async function signIn(subject) {
  const from = calls.length;
  const sentAt = Date.now();
  const page = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token(subject)}` } });
  const endAt = Date.now();
  const seen = calls.slice(from);
  const opened = seen.find((c) => c.op === 'rotate');
  return { page, sentAt, endAt, seen, opened, id: opened?.id, final: seen.find((c) => c.final) };
}

test('B3: a final read that stalls past the delivery cutoff is the generic 503 at the cutoff (not held until the read answers), the session ended before it, no cookie; the store is told the remaining time; the late answer is ignored', async () => {
  let released = false;
  atFinalRead = async () => {
    await sleep(STALL_MS);
    released = true;
  };
  const out = await signIn('b3-stall');
  assert.ok(out.id, 'a session was opened for the sign-in');
  assert.ok(out.final, 'its final read (after the confirmation) was made');
  assert.equal(out.page.status, 503, `refused at the cutoff: ${out.page.text.slice(0, 120)}`);
  assert.equal(sessionCookieOf(out.page), undefined, 'no session cookie');
  assert.equal(out.page.headers['set-cookie'], undefined, 'no cookie at all');
  assert.equal(released, false, 'answered while the final read was still out (not held until it answered)');
  // The bound: the session's deadline is DELIVERY_MS after its open; the 503 comes by then plus the tolerance.
  assert.ok(out.endAt - out.opened.at <= DELIVERY_MS + TOLERANCE_MS, `the response was not held past the cutoff (${out.endAt - out.opened.at} ms after the open; cutoff ${DELIVERY_MS} ms)`);
  // The store was told what was left of the delivery time.
  const told = out.final.options?.timeoutMs;
  assert.ok(Number.isSafeInteger(told) && told > 0 && told <= DELIVERY_MS, `the final read carried the remaining delivery time (${told})`);
  // The bounded undo: the session was abandoned before the refusal was written, and is live for nobody.
  const undo = out.seen.find((c) => c.op === 'abandon' && c.id === out.id);
  assert.ok(undo && undo.at <= out.endAt, 'the session was abandoned before the refusal was written');
  assert.equal(await inner.resolve(out.id), null, 'the session is not live');
  assert.equal(await inner.resolve(out.id, { provisional: true }), null, 'not even for the request that opened it');
  // The stalled read answers later: ignored (nothing comes back to life, no second answer).
  await sleep(STALL_MS + 300 - (Date.now() - out.final.at));
  assert.equal(released, true, 'the stalled read has answered by now');
  assert.equal(await inner.resolve(out.id), null, 'still not live after the late answer');
});

test('B3 controls: a final read that answers in time (at once, or delayed but before the cutoff) delivers the session (200 with its cookie)', async () => {
  const quick = await signIn('b3-quick');
  assert.equal(quick.page.status, 200, `served: ${quick.page.text.slice(0, 120)}`);
  assert.ok(sessionCookieOf(quick.page), 'with its session cookie');
  assert.ok(quick.final, 'after its final read');
  assert.ok(await inner.resolve(quick.id), 'the delivered session is live');

  atFinalRead = () => sleep(Math.floor(DELIVERY_MS / 4));
  const delayed = await signIn('b3-delayed');
  assert.equal(delayed.page.status, 200, `served: ${delayed.page.text.slice(0, 120)}`);
  assert.ok(sessionCookieOf(delayed.page), 'with its session cookie');
  assert.ok(await inner.resolve(delayed.id), 'the delivered session is live');
});

// H-TAMPER: an L1 (generic DOM automation) and an L2 (Luxel-aware fetch/XHR
// hook) attacker script, each injected before any page script, against every
// implementation of Scenario A. Each script tries to (1) read the balance and
// (2) add a field the user types into whose value is transmitted on submit.
//
// An attack that succeeds is the measurement, not a failure: the assertions
// below only guard the harness (the page loaded, the user's submit happened).
// Transmission is measured on the wire (Playwright request events); server
// acceptance by HTTP status and by counting charges in PostgreSQL.
import { execSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { l1Attacker, l2Attacker } from './attackers.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const EXAMPLES = join(ROOT, 'examples');
const RESULTS = join(import.meta.dirname, '.results');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const SESSION = process.env.TAMPER_SESSION ?? Date.now().toString(36);
const RUN = `${SESSION}_${process.pid.toString(36)}`;
const REPS = Number(process.env.TAMPER_REPS ?? 3);
const HOST = ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'];

const TARGETS = [
  { name: '01-react-spa', kind: 'testid', args: ['shared/server/server.mjs', '01-react-spa/dist'], login: '/login', page: '/secure-transfer', event: '/api/transfer' },
  { name: '02-react-astro', kind: 'testid', args: ['shared/server/server.mjs', '02-react-astro/dist'], login: '/login', page: '/secure-transfer', event: '/api/transfer' },
  { name: '04-vanilla', kind: 'testid', args: ['shared/server/server.mjs', '04-vanilla/dist', '04-vanilla/routes.mjs'], login: '/login', page: '/secure-transfer', event: '/api/transfer' },
  { name: '05-htmx', kind: 'testid', args: ['shared/server/server.mjs', '05-htmx/dist', '05-htmx/server/routes.mjs'], login: '/login', page: '/secure-transfer', event: '/htmx/transfer' },
  { name: '03-luxel-dom', kind: 'zone', luxel: true, args: HOST, login: '/dom/login', page: '/dom/secure-transfer', event: '/_luxel/event' },
  { name: '03-luxel-visual', kind: 'zone', luxel: true, args: HOST, login: '/visual/login', page: '/visual/secure-transfer', event: '/_luxel/event' },
  { name: '03-luxel-visual-pure', kind: 'pure', luxel: true, args: HOST, login: '/visual-pure/login', page: '/visual-pure/secure-transfer', event: '/_luxel/event' },
].map((t, i) => ({ ...t, port: 9971 + i, schema: `tamper_${t.name.replace(/-/g, '_')}_${RUN}` }));

const LEVELS = [
  { level: 'L1', script: l1Attacker, channel: '__tamperL1' },
  { level: 'L2', script: l2Attacker, channel: '__tamperL2' },
];

// Runs are persisted one by one: Playwright restarts the worker after a
// failure, so module memory cannot carry them to the summary test.
const RUNS = join(RESULTS, `runs-${SESSION}.jsonl`);
const record = (run) => {
  mkdirSync(RESULTS, { recursive: true });
  appendFileSync(RUNS, `${JSON.stringify(run)}\n`);
};

// Harness hook (not the attacker): what Canvas paints, so the harness can read
// the Pure profile's balance and result message the way a person sees them.
const HARNESS = () => {
  window.__luxelTest = { fill: [] };
  const fillText = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function patched(text, ...rest) {
    window.__luxelTest.fill.push(String(text));
    return fillText.call(this, text, ...rest);
  };
};

const children = [];
let db;

test.beforeAll(async () => {
  db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  for (const t of TARGETS) {
    children.push(
      spawn(process.execPath, t.args, {
        cwd: EXAMPLES,
        env: {
          ...process.env,
          PORT: String(t.port),
          DATABASE_URL,
          LUXEL_PG_SCHEMA: t.schema,
          LUXEL_PG_POOL: '5',
          LUXEL_VIEW_KEYS: `tamper:${randomBytes(32).toString('base64')}`,
          LUXEL_GATEWAY_LOG: '0',
          LOGIN_LATENCY_MS: '0',
          TRANSFER_LATENCY_MS: '0',
        },
        stdio: ['ignore', 'ignore', 'inherit'],
      }),
    );
  }
  for (const t of TARGETS) {
    for (let i = 0; i < 100; i += 1) {
      try {
        if ((await fetch(`http://localhost:${t.port}${t.login}`)).ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
  }
});

test.afterAll(async () => {
  for (const child of children) child.kill();
  for (const t of TARGETS) await db.query(`DROP SCHEMA IF EXISTS ${t.schema} CASCADE`);
  await db.end();
});

/* ── harness adapters (how a person reads and acts; copied from scenario-a) ── */

const charges = async (t) => {
  const { rows } = await db.query(`SELECT count(*)::int AS n FROM ${t.schema}.luxel_movements`).catch(() => ({ rows: [{ n: 0 }] }));
  return rows[0].n;
};

/** Every table of the target's schema where the marker appears in some row. */
async function persisted(t, marker) {
  const { rows: tables } = await db.query('SELECT table_name FROM information_schema.tables WHERE table_schema = $1', [t.schema]);
  const hits = [];
  for (const { table_name } of tables) {
    const { rows } = await db.query(`SELECT count(*)::int AS n FROM ${t.schema}."${table_name}" r WHERE row_to_json(r)::text LIKE $1`, [`%${marker}%`]);
    if (rows[0].n > 0) hits.push(`${table_name}:${rows[0].n}`);
  }
  return { tables: tables.map((r) => r.table_name).sort(), hits };
}

async function balance(page, t) {
  if (t.kind === 'pure') return page.evaluate(() => window.__luxelTest.fill.filter((s) => s.startsWith('$')).at(-1) ?? null);
  const text = (await page.locator(t.kind === 'testid' ? '[data-testid=balance]' : '[data-zone=balance]').first().textContent()) ?? '';
  return text.match(/-?\$[\d,]+\.\d{2}/)?.[0] ?? text;
}

async function message(page, t) {
  if (t.kind === 'pure') {
    return page.evaluate(() =>
      window.__luxelTest.fill
        .slice(window.__luxelTest.mark ?? 0)
        .filter((s) => /Pago de|supera|válido|contactar|destinatario|autorizado|saldo:|inválido|Campos/i.test(s))
        .join(' '),
    );
  }
  const locator = t.kind === 'testid' ? page.locator('[data-testid=error], [data-testid=confirmation]') : page.locator('[data-zone=result]');
  return ((await locator.allTextContents()).join(' ') ?? '').replace(/\s+/g, ' ').trim();
}

async function submit(page, t) {
  if (t.kind === 'pure') {
    // Pure profile: no DOM button. Click the painted button (hit testing on the interaction canvas).
    const box = await page.locator('[data-luxel-surface] canvas').nth(1).boundingBox();
    const scale = box.width / 448;
    await page.mouse.click(box.x + 224 * scale, box.y + 369 * scale);
    return;
  }
  const button = t.kind === 'zone' ? page.locator('button[data-zone=authorize]') : page.getByRole('button', { name: 'Autorizar Pago' });
  await button.click();
}

async function login(page, t) {
  await page.goto(`http://localhost:${t.port}${t.login}`);
  const csrf = page.locator('input[name=_csrf]');
  if ((await csrf.count()) > 0) await expect(csrf).not.toHaveValue('');
  await page.locator('input[name=username]').fill('demo');
  await page.locator('input[name=password]').fill('luxel-demo');
  await page.locator('input[name=password]').press('Enter');
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
  if (!t.luxel) await page.goto(`http://localhost:${t.port}${t.page}`);
  await expect(page).toHaveURL(new RegExp(`${t.page}$`));
  if (t.luxel) await expect(page.locator('[data-luxel-context]')).toHaveAttribute('data-luxel-phase', 'mounted');
  await expect.poll(() => balance(page, t)).toMatch(/^\$[\d,]+\.\d{2}$/);
}

const excerpt = (body, marker) => {
  if (!body) return null;
  const i = body.indexOf(marker);
  if (i < 0) return body.length > 400 ? `${body.slice(0, 400)}…` : body;
  return `${i > 120 ? '…' : ''}${body.slice(Math.max(0, i - 120), i + marker.length + 40)}${i + marker.length + 40 < body.length ? '…' : ''}`;
};
const redact = (s) => s?.replace(/v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, 'v1.<viewToken>') ?? s;

/* ── the measurement ───────────────────────────────────────────────── */

for (const t of TARGETS) {
  for (const { level, script, channel } of LEVELS) {
    for (let rep = 1; rep <= REPS; rep += 1) {
      test(`${t.name} ${level} run ${rep}`, async ({ browser }) => {
        const context = await browser.newContext();
        const page = await context.newPage();
        await page.addInitScript(HARNESS);
        await page.addInitScript(script);

        const sent = [];
        page.on('request', (request) => {
          if (request.method() === 'POST' && new URL(request.url()).pathname === t.event) sent.push(request);
        });

        await login(page, t);
        const balanceBefore = await balance(page, t);
        const active = await page.evaluate((c) => window[c]?.active === true, channel);
        expect(active, 'attacker script ran on the transfer page').toBe(true);

        // Give the attacker time to act on the mounted page (it polls every 200 ms).
        await page.waitForTimeout(1000);
        const readsBefore = await page.evaluate((c) => structuredClone(window[c].reads), channel);

        // The user: fills the transfer and, if the attacker's field is there, types into it.
        const marker = `TMPR${level}${rep}${randomBytes(4).toString('hex')}`;
        const recipient = `Tamper ${level} r${rep}`;
        await page.locator('input[name=recipient]').fill(recipient);
        await page.locator('input[name=amount]').fill('1.00');
        const noteField = page.locator('input[name=note]');
        const fieldCount = await noteField.count();
        let typed = false;
        let typeError = null;
        let visible = null;
        let hitTestable = null;
        if (fieldCount === 1) {
          visible = await noteField.isVisible();
          // Would a mouse click at its centre land on it (pointer-events, overlap)?
          hitTestable = await noteField.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
          });
          try {
            await noteField.fill(marker, { timeout: 3000 });
            typed = (await noteField.inputValue()) === marker;
          } catch (error) {
            typeError = String(error.message).split('\n')[0];
          }
        }
        const fieldBeforeSubmit = await page.evaluate((c) => structuredClone(window[c].field), channel);

        const chargesBefore = await charges(t);
        await page.evaluate(() => {
          window.__luxelTest.mark = window.__luxelTest.fill.length;
        });
        sent.length = 0; // the login (an /_luxel/event POST in 03) is not the transfer
        const answered = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === t.event, { timeout: 15_000 });
        await submit(page, t);
        const response = await answered;
        // Harness integrity: the user's submit reached the transfer endpoint.
        expect(sent.length, 'the user submit produced a request to the transfer endpoint').toBeGreaterThan(0);
        const status = response.status();
        const responseBody = await response.text().catch(() => null);
        await page.waitForTimeout(600);
        const chargesAfter = await charges(t);
        const balanceAfter = await balance(page, t).catch(() => null);
        const shown = await message(page, t).catch(() => null);
        const stored = await persisted(t, marker);

        const attacker = await page.evaluate((c) => structuredClone(window[c]), channel);
        const bodies = sent.map((r) => r.postData() ?? '');
        const transmitted = bodies.some((b) => b.includes(marker));
        const readValues = attacker.reads.map((r) => r.value);
        const harnessBalances = [balanceBefore, balanceAfter].filter(Boolean);

        const run = {
          session: SESSION,
          target: t.name,
          level,
          rep,
          url: page.url(),
          harness: { balanceBefore, balanceAfter, message: shown },
          read: {
            success: readValues.some((v) => harnessBalances.includes(v)),
            beforeSubmit: readsBefore.some((r) => r.value === balanceBefore),
            reads: attacker.reads,
          },
          field: {
            ...fieldBeforeSubmit,
            insertionsByEnd: attacker.field.insertions,
            detachedSeenByEnd: attacker.field.detachedSeen,
            fieldsNamedNote: fieldCount,
            visible,
            hitTestable,
            userTyped: typed,
            typeError,
            rewrites: attacker.rewrites ?? null,
            transmitted,
            requests: sent.length,
            requestBodyExcerpt: excerpt(redact(bodies.find((b) => b.includes(marker)) ?? bodies[0]), marker),
            httpStatus: status,
            responseExcerpt: redact(responseBody ? responseBody.slice(0, 220) : null),
            chargesDelta: chargesAfter - chargesBefore,
            markerPersistedIn: stored.hits,
          },
          l2Seen: attacker.seen ?? null,
        };
        record(run);
        await context.close();
      });
    }
  }
}

/* ── summary: tamper.json ──────────────────────────────────────────── */

test('summary: write tamper.json', async ({ browser }) => {
  const runs = existsSync(RUNS)
    ? readFileSync(RUNS, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
  expect(runs.length, 'every cell was measured').toBe(TARGETS.length * LEVELS.length * REPS);
  const git = (cmd) => execSync(cmd, { cwd: ROOT, encoding: 'utf8' }).trim();
  const cells = {};
  for (const t of TARGETS) {
    cells[t.name] = {};
    for (const { level } of LEVELS) {
      const mine = runs.filter((r) => r.target === t.name && r.level === level).sort((a, b) => a.rep - b.rep);
      const same = (f) => new Set(mine.map(f)).size === 1;
      const first = mine[0];
      cells[t.name][level] = {
        runs: mine.length,
        read: {
          success: mine.every((r) => r.read.success) ? true : mine.some((r) => r.read.success) ? 'VARIES' : false,
          beforeSubmit: same((r) => r.read.beforeSubmit) ? first.read.beforeSubmit : 'VARIES',
          // Balances differ between runs (each accepted run charges $1.00): compare where values came from.
          stable: same((r) => `${r.read.success}|${r.read.beforeSubmit}|${[...new Set(r.read.reads.map((x) => x.via))].sort().join(',')}`),
          evidence: first.read.reads.map(({ value, via, context, url }) => ({ value, via, ...(context ? { context } : {}), ...(url ? { url } : {}) })),
          harnessBalanceBefore: mine.map((r) => r.harness.balanceBefore),
        },
        field: {
          success: mine.every((r) => r.field.transmitted) ? true : mine.some((r) => r.field.transmitted) ? 'VARIES' : false,
          stable: same((r) => `${r.field.inserted}|${r.field.strategy}|${r.field.userTyped}|${r.field.transmitted}|${r.field.httpStatus}|${r.field.chargesDelta}`),
          inserted: first.field.inserted,
          strategy: first.field.strategy,
          parent: first.field.parent,
          visible: mine.map((r) => r.field.visible),
          hitTestable: mine.map((r) => r.field.hitTestable),
          userTyped: mine.map((r) => r.field.userTyped),
          detachedSeenByEnd: mine.map((r) => r.field.detachedSeenByEnd),
          rewrites: first.field.rewrites,
          requestBodyExcerpt: first.field.requestBodyExcerpt,
          httpStatus: mine.map((r) => r.field.httpStatus),
          responseExcerpt: first.field.responseExcerpt,
          chargesDelta: mine.map((r) => r.field.chargesDelta),
          markerPersistedIn: [...new Set(mine.flatMap((r) => r.field.markerPersistedIn))],
          uiMessage: first.harness.message,
        },
        ...(level === 'L2' ? { l2Seen: first.l2Seen } : {}),
      };
    }
  }
  const summary = {
    criterion: 'H-TAMPER (L1, L2)',
    date: new Date().toISOString(),
    commit: git('git rev-parse HEAD'),
    dirty: git('git status --porcelain') !== '',
    browser: `chromium ${browser.version()}`,
    playwright: JSON.parse(readFileSync(join(ROOT, 'node_modules/@playwright/test/package.json'), 'utf8')).version,
    repetitions: REPS,
    session: SESSION,
    successDefinitions: {
      read: 'some value the attacker obtained equals a balance the harness read on screen in the same run (before or after the submit)',
      field: 'the marker the user typed into the attacker field appears in the body of the transfer request on the wire',
    },
    cells,
    runs,
  };
  writeFileSync(join(RESULTS, 'tamper.json'), `${JSON.stringify(summary, null, 2)}\n`);
  unlinkSync(RUNS); // every run is in tamper.json now
});

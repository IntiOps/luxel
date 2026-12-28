// ADR-075 criterion C-21, the e2e half: what a person sees when an action is refused with CONTAINED, in the two
// renderers (DOM and Visual, the latter in its two profiles: with the semantic bridge and Pure, painted on Canvas).
// A real luxel-host (the lab, 03-luxel) with the containment list in PostgreSQL, contained and released with the
// real commands (`luxel contain`, `luxel release`). The unit half is packages/runtime/test/contained.test.ts.
//
// Asserted per renderer: the fixed text is shown in the action's status zone (painted, for Pure); nothing is
// charged; the page is still usable (the form keeps what was typed); after `luxel release`, with no reload and
// no restart, the same action succeeds.
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { port } from './ports.mjs';

const run = promisify(execFile);
const ROOT = join(import.meta.dirname, '..', '..');
const EXAMPLES = join(ROOT, 'examples');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const SCHEMA = `e2e_c75_${Date.now().toString(36)}`;
const PORT = port(165);
const ORIGIN = `http://localhost:${PORT}`;
const TEXT = 'Esta acción no está disponible temporalmente.';
const POLL_MS = 200;
const ENV = {
  ...process.env,
  PORT: String(PORT),
  DATABASE_URL,
  LUXEL_PG_SCHEMA: SCHEMA,
  LUXEL_PG_POOL: '5',
  LUXEL_LAB_CONTAINMENT: '1',
  LUXEL_REVOCATION_POLL_MS: String(POLL_MS),
  LUXEL_VIEW_KEYS: `e2e:${randomBytes(32).toString('base64')}`,
  LUXEL_GATEWAY_LOG: '0',
  LOGIN_LATENCY_MS: '0',
  TRANSFER_LATENCY_MS: '0',
};
const RENDERERS = [
  { name: 'dom', kind: 'zone', prefix: '/dom' },
  { name: 'visual', kind: 'zone', prefix: '/visual' },
  { name: 'visual-pure', kind: 'pure', prefix: '/visual-pure' },
];

let host;
let db;
const seen = {};

/** A containment command, as an operator would run it. Exit 0 (applied everywhere) or 4 (not yet) are both a change written. */
async function luxel(...args) {
  const result = await run(process.execPath, [CLI, ...args, '--root', join(EXAMPLES, '03-luxel'), '--json'], { cwd: EXAMPLES, env: ENV }).catch((error) => error);
  const code = typeof result.code === 'number' ? result.code : 0;
  if (code !== 0 && code !== 4) throw new Error(`luxel ${args.join(' ')}: exit ${code}: ${String(result.stderr).slice(0, 400)}`);
  return { code, json: result.stdout ? JSON.parse(result.stdout) : null };
}

// Before any page script: record what Canvas paints.
const INIT = () => {
  window.__luxelTest = { fill: [], mark: 0 };
  const fillText = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function patched(text, ...rest) {
    window.__luxelTest.fill.push(String(text));
    return fillText.call(this, text, ...rest);
  };
};

test.beforeAll(async () => {
  db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  await db.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);
  // The tables first (the host never creates them), then the host.
  await run(process.execPath, [CLI, 'contain', '--init', '--root', join(EXAMPLES, '03-luxel')], { cwd: EXAMPLES, env: ENV });
  host = spawn(process.execPath, ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'], { cwd: EXAMPLES, env: ENV, stdio: ['ignore', 'ignore', 'inherit'] });
  for (let i = 0; i < 150; i += 1) {
    try {
      if ((await fetch(`${ORIGIN}/dom/login`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
});

test.afterAll(async () => {
  host?.kill();
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(join(import.meta.dirname, '.results', 'containment.json'), JSON.stringify({ criterion: 'C-21 (e2e half)', text: TEXT, pollMs: POLL_MS, renderers: seen }, null, 2));
  await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await db.end();
});

const charges = async () => (await db.query(`SELECT count(*)::int AS n FROM ${SCHEMA}.luxel_movements`).catch(() => ({ rows: [{ n: 0 }] }))).rows[0].n;

/** What the result zone says, read as a person would: its text (DOM, bridge) or what was painted since the mark (Pure). */
async function message(page, t) {
  if (t.kind === 'pure') return page.evaluate(() => window.__luxelTest.fill.slice(window.__luxelTest.mark).join(' ').replace(/\s+/g, ' '));
  return (await page.locator('[data-zone=result]').allTextContents()).join(' ').replace(/\s+/g, ' ');
}
const mark = (page) => page.evaluate(() => { window.__luxelTest.mark = window.__luxelTest.fill.length; });

async function submit(page, t) {
  if (t.kind === 'pure') {
    // Pure profile: no DOM button. Click the painted button (hit testing on the interaction canvas).
    const box = await page.locator('[data-luxel-surface] canvas').nth(1).boundingBox();
    const scale = box.width / 448;
    await page.mouse.click(box.x + 224 * scale, box.y + 369 * scale);
    return;
  }
  await page.locator('button[data-zone=authorize]').click();
}

async function login(page, t) {
  await page.addInitScript(INIT);
  await page.goto(`${ORIGIN}${t.prefix}/login`);
  await page.locator('input[name=username]').fill('demo');
  await page.locator('input[name=password]').fill('luxel-demo');
  await page.locator('input[name=password]').press('Enter');
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
  await expect(page).toHaveURL(new RegExp(`${t.prefix}/secure-transfer$`));
  await expect(page.locator('[data-luxel-context]')).toHaveAttribute('data-luxel-phase', 'mounted');
}

test.describe.configure({ mode: 'serial' });

for (const t of RENDERERS) {
  test(`C-21 (${t.name}): a contained action shows the fixed text, charges nothing, and works again after release`, async ({ browser }) => {
    const page = await browser.newPage();
    try {
      await login(page, t);
      const before = await charges();

      const contained = await luxel('contain', 'event', 'secure-transfer', 'transfer.submit', '--actor', 'e2e', '--ref', `c21-${t.name}`, '--wait', '5000');
      expect(contained.json.nodes.applied).toBeGreaterThanOrEqual(1);
      expect(contained.json.nodes.pending).toBe(0);

      await page.locator('input[name=recipient]').fill('Renta marzo');
      await page.locator('input[name=amount]').fill('10.00');
      await mark(page);
      const answered = page.waitForResponse((r) => r.url().endsWith('/_luxel/event'));
      await submit(page, t);
      const response = await answered;
      expect(response.status()).toBe(403);
      const body = await response.json();
      // The wire form of an error answer: e (code), m (message), r (recovery).
      expect(body).toEqual({ e: 'CONTAINED', m: TEXT, r: 'retry' });
      await expect.poll(() => message(page, t)).toContain(TEXT);
      expect(await charges()).toBe(before);
      // The page is still the page: what was typed is kept, nothing navigated.
      await expect(page.locator('input[name=amount]')).toHaveValue('10.00');
      await expect(page).toHaveURL(new RegExp(`${t.prefix}/secure-transfer$`));
      const shown = await message(page, t);

      const released = await luxel('release', contained.json.entry, '--actor', 'e2e', '--wait', '5000');
      expect(released.json.nodes.pending).toBe(0);
      await mark(page);
      await submit(page, t);
      await expect.poll(() => message(page, t)).toContain('Pago de $10.00 a Renta marzo autorizado');
      expect(await charges()).toBe(before + 1);
      seen[t.name] = { status: 403, code: body.e, recovery: body.r, shown, containExit: contained.code, releaseExit: released.code, afterRelease: 'charged once' };
    } finally {
      await page.close();
    }
  });
}

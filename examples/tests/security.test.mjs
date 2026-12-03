// Security acceptance tests for both v2 examples, against the production server
// and the real build output:   npm run build && npm run test:security
//
// HTTP checks use fetch with redirect: 'manual' (what `curl` without a cookie
// sees); browser checks drive headless Chrome over CDP.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launchChrome, loginOverHttp, openPage, sleep } from '../bench/cdp.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EXAMPLES = [
  { name: '01-react-spa', port: 9311, pages: ['/', '/transactions-v1', '/transfer', '/dashboard', '/transactions'] },
  { name: '02-react-astro', port: 9312, pages: ['/', '/transactions-v1', '/transactions-static', '/transfer', '/dashboard', '/transactions'] },
];
const USER_DATA = /Valeria|Mercado Central|Cuenta corriente|\$\d/;

const servers = [];
let chrome;
// Transfers need PostgreSQL (ADR-002): `npm run db:up` at the repo root, or DATABASE_URL.
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const RUN = Date.now().toString(36);

async function startServer({ name, port }) {
  const child = spawn(process.execPath, [join(ROOT, 'shared/server/server.mjs'), join(ROOT, name, 'dist')], {
    env: {
      ...process.env,
      PORT: String(port),
      LOGIN_LATENCY_MS: '0',
      TRANSFER_LATENCY_MS: '0',
      DATABASE_URL,
      LUXEL_PG_SCHEMA: `examples_test_${port}_${RUN}`,
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  servers.push(child);
  for (let i = 0; i < 100; i += 1) {
    try {
      if ((await fetch(`http://localhost:${port}/healthz`)).ok) return;
    } catch {
      await sleep(100);
    }
  }
  throw new Error(`${name} did not start on :${port}`);
}

before(async () => {
  await Promise.all(EXAMPLES.map(startServer));
  chrome = await launchChrome({ port: 9399 });
});

after(async () => {
  await chrome?.close();
  for (const child of servers) child.kill();
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  for (const { port } of EXAMPLES) await client.query(`DROP SCHEMA IF EXISTS examples_test_${port}_${RUN} CASCADE`);
  await client.end();
});

/** fetch that never follows redirects; `cookie` is a "name=value" pair. */
function request(origin, path, { method = 'GET', cookie, originHeader, csrf, json, form, idempotencyKey, ifNoneMatch } = {}) {
  const headers = {};
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  if (ifNoneMatch) headers['If-None-Match'] = ifNoneMatch;
  if (cookie) headers.Cookie = cookie;
  if (originHeader) headers.Origin = originHeader;
  if (csrf) headers['X-CSRF-Token'] = csrf;
  let body;
  if (json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  }
  if (form !== undefined) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(form).toString();
  }
  return fetch(origin + path, { method, headers, body, redirect: 'manual' });
}

for (const example of EXAMPLES) {
  const origin = `http://localhost:${example.port}`;

  describe(`${example.name}`, () => {
    test('without a cookie, protected pages answer 302 to /login with an empty body', async () => {
      for (const path of example.pages) {
        const response = await request(origin, path);
        assert.equal(response.status, 302, path);
        assert.equal(new URL(response.headers.get('location'), origin).pathname, '/login', path);
        assert.equal(await response.text(), '', `${path} body`);
      }
    });

    test('without a cookie, the API answers 401 and no user data', async () => {
      for (const path of ['/api/dashboard', '/api/transactions', '/api/accounts', '/api/ledger/dashboard', '/api/ledger/transactions']) {
        const response = await request(origin, path);
        assert.equal(response.status, 401, path);
        assert.doesNotMatch(await response.text(), USER_DATA, path);
      }
      const transfer = await request(origin, '/api/transfer', {
        method: 'POST',
        originHeader: origin,
        json: { recipient: 'x', amountCents: 100 },
      });
      assert.equal(transfer.status, 401);
      const session = await (await request(origin, '/api/session')).json();
      assert.equal(session.user, null, 'an anonymous /api/session carries no user');
    });

    test('the session cookie is HttpOnly, Secure, SameSite=Strict, __Host- and expires', async () => {
      const response = await request(origin, '/api/session');
      const cookie = response.headers.getSetCookie()[0] ?? '';
      assert.match(cookie, /^__Host-luxel_session=/);
      for (const attribute of [/; HttpOnly/i, /; Secure/i, /; SameSite=Strict/i, /; Path=\//, /; Max-Age=\d+/]) {
        assert.match(cookie, attribute);
      }
      const login = await loginOverHttp(origin);
      assert.ok(login);
    });

    // ADR-006: API responses carry `no-store` (with nosniff and same-origin CORP); documents
    // with user data (02's SSR pages) keep `private, no-store`. Both forbid any storage.
    test('responses with user data are never stored (Cache-Control no-store)', async () => {
      const { header } = await loginOverHttp(origin);
      const paths = ['/api/dashboard', '/api/transactions', '/api/accounts'];
      if (example.name === '02-react-astro') paths.push(...example.pages);
      for (const path of paths) {
        const response = await request(origin, path, { cookie: header });
        assert.equal(response.status, 200, path);
        const isApi = path.startsWith('/api/');
        assert.equal(response.headers.get('cache-control'), isApi ? 'no-store' : 'private, no-store', path);
        if (isApi) {
          assert.equal(response.headers.get('x-content-type-options'), 'nosniff', path);
          assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin', path);
          assert.equal(response.headers.get('content-security-policy'), null, `${path}: no document policy on an API response`);
        }
        assert.match(await response.text(), USER_DATA, `${path} has data when signed in`);
      }
    });

    // Sprint 8 (Scenarios B and C): the ledger API keeps the API policy; the dashboard is the
    // documented exception that makes 304 possible (private, no-cache + ETag, never shared).
    test('ledger API: transactions no-store; dashboard private, no-cache with ETag and 304', async () => {
      const { header } = await loginOverHttp(origin);
      const page = await request(origin, '/api/ledger/transactions?page=2', { cookie: header });
      assert.equal(page.status, 200);
      assert.equal(page.headers.get('cache-control'), 'no-store');
      assert.equal((await page.json()).rows.length <= 50, true);
      const dashboard = await request(origin, '/api/ledger/dashboard', { cookie: header });
      assert.equal(dashboard.status, 200);
      assert.equal(dashboard.headers.get('cache-control'), 'private, no-cache');
      const etag = dashboard.headers.get('etag');
      assert.match(etag ?? '', /^"\d+"$/);
      for (const response of [page, dashboard]) {
        assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
        assert.equal(response.headers.get('content-security-policy'), null);
      }
      const unchanged = await request(origin, '/api/ledger/dashboard', { cookie: header, ifNoneMatch: etag ?? '' });
      assert.equal(unchanged.status, 304);
      assert.equal(await unchanged.text(), '');
    });

    test('after logout (API), the old cookie no longer works', async () => {
      const { header, csrfToken } = await loginOverHttp(origin);
      const logout = await request(origin, '/api/logout', { method: 'POST', cookie: header, originHeader: origin, csrf: csrfToken });
      assert.equal(logout.status, 204);
      assert.match(logout.headers.getSetCookie()[0] ?? '', /Max-Age=0/);
      assert.equal((await request(origin, '/api/dashboard', { cookie: header })).status, 401);
      assert.equal((await request(origin, '/', { cookie: header })).status, 302);
    });

    test('after logout (HTML form, no JavaScript), the old cookie no longer works', async () => {
      const { header, csrfToken } = await loginOverHttp(origin);
      const logout = await request(origin, '/logout', {
        method: 'POST',
        cookie: header,
        originHeader: origin,
        form: { _csrf: csrfToken },
      });
      assert.equal(logout.status, 303);
      assert.equal(logout.headers.get('location'), '/login');
      assert.equal((await request(origin, '/api/dashboard', { cookie: header })).status, 401);
    });

    test('a POST with another Origin, or with no Origin, is rejected', async () => {
      const { header, csrfToken } = await loginOverHttp(origin);
      const transfer = { recipient: 'x', amountCents: 100 };
      for (const originHeader of ['https://evil.example', 'http://localhost:1', undefined]) {
        const api = await request(origin, '/api/transfer', { method: 'POST', cookie: header, originHeader, csrf: csrfToken, json: transfer });
        assert.equal(api.status, 403, `transfer with Origin ${originHeader}`);
        const form = await request(origin, '/logout', { method: 'POST', cookie: header, originHeader, form: { _csrf: csrfToken } });
        assert.equal(form.status, 403, `logout form with Origin ${originHeader}`);
      }
      assert.equal((await request(origin, '/api/dashboard', { cookie: header })).status, 200, 'session survived');
    });

    test('a POST without the CSRF token, or with a wrong one, is rejected', async () => {
      const { header } = await loginOverHttp(origin);
      for (const csrf of [undefined, 'not-the-token']) {
        const api = await request(origin, '/api/transfer', {
          method: 'POST',
          cookie: header,
          originHeader: origin,
          csrf,
          json: { recipient: 'x', amountCents: 100 },
        });
        assert.equal(api.status, 403, `transfer csrf=${csrf}`);
        const logout = await request(origin, '/api/logout', { method: 'POST', cookie: header, originHeader: origin, csrf });
        assert.equal(logout.status, 403, `api logout csrf=${csrf}`);
        const form = await request(origin, '/logout', {
          method: 'POST',
          cookie: header,
          originHeader: origin,
          form: csrf ? { _csrf: csrf } : {},
        });
        assert.equal(form.status, 403, `logout form csrf=${csrf}`);
      }
      const anonymous = await request(origin, '/api/session');
      const cookie = (anonymous.headers.getSetCookie()[0] ?? '').split(';')[0];
      const login = await request(origin, '/login', {
        method: 'POST',
        cookie,
        originHeader: origin,
        form: { username: 'demo', password: 'luxel-demo' },
      });
      assert.equal(login.status, 403, 'login form without CSRF');
      assert.equal((await request(origin, '/api/dashboard', { cookie: header })).status, 200, 'session survived');
    });

    test('a transfer is validated on the server against the stored balance', async () => {
      const { header, csrfToken } = await loginOverHttp(origin);
      let n = 0;
      const post = (amountCents, idempotencyKey = `examples-test-key-${(n += 1)}`) =>
        request(origin, '/api/transfer', {
          method: 'POST',
          cookie: header,
          originHeader: origin,
          csrf: csrfToken,
          idempotencyKey,
          json: { recipient: 'Renta', amountCents },
        });
      assert.equal((await post(150_001)).status, 422);
      assert.equal((await post(100, '')).status, 400, 'an Idempotency-Key is required');
      const ok = await post(25_050);
      assert.equal(ok.status, 200);
      assert.equal((await ok.json()).newBalanceCents, 150_000 - 25_050);
    });

    test('browser: localStorage, sessionStorage and document.cookie hold nothing after login', async () => {
      const page = await openPage(chrome);
      try {
        await page.navigate(`${origin}/login`);
        await page.waitFor(`!!document.querySelector('#username')`);
        await page.evaluate(`(() => {
          const set = (selector, value) => {
            const input = document.querySelector(selector);
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
            input.dispatchEvent(new Event('input', { bubbles: true }));
          };
          set('#username', 'demo');
          set('#password', 'luxel-demo');
          document.querySelector('form[action="/login"]').requestSubmit();
        })()`);
        assert.ok(await page.waitFor(`location.pathname === '/' && !!document.querySelector('[data-testid=dashboard]')`), 'reached the dashboard');
        const storage = await page.evaluate(`({ local: localStorage.length, session: sessionStorage.length, cookie: document.cookie })`);
        assert.deepEqual(storage, { local: 0, session: 0, cookie: '' });
      } finally {
        await page.close();
      }
    });
  });
}

describe('02-react-astro without client JavaScript', () => {
  const origin = 'http://localhost:9312';

  /** Script URLs a page loads, following static imports through the build output. */
  function scriptClosure(html) {
    const dir = join(ROOT, '02-react-astro/dist/client');
    const seen = new Set();
    const queue = [...html.matchAll(/(?:src|component-url|renderer-url)="(\/_astro\/[^"]+\.js)"/g)].map((m) => m[1]);
    for (const inline of html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)) {
      for (const m of inline[1].matchAll(/["'](\/_astro\/[^"']+\.js)["']/g)) queue.push(m[1]);
    }
    while (queue.length) {
      const url = queue.pop();
      if (seen.has(url)) continue;
      seen.add(url);
      const code = readFileSync(join(dir, url), 'utf8');
      for (const m of code.matchAll(/(?:from|import)\s*\(?\s*"\.\/([^"]+\.js)"/g)) queue.push(`/_astro/${m[1]}`);
    }
    return seen;
  }

  const reactChunks = () =>
    readdirSync(join(ROOT, '02-react-astro/dist/client/_astro'))
      .filter((file) => file.endsWith('.js'))
      .filter((file) => {
        const code = readFileSync(join(ROOT, '02-react-astro/dist/client/_astro', file), 'utf8');
        return code.includes('react.production') || code.includes('__CLIENT_INTERNALS_DO_NOT_USE') || /^(client|react|jsx-runtime)\./.test(file);
      })
      .map((file) => `/_astro/${file}`);

  test('pages without interactive islands load no React/ReactDOM chunk (build output)', async () => {
    const react = reactChunks();
    assert.ok(react.length > 0, 'found the React chunks in the build');
    const { header } = await loginOverHttp(origin);
    const anonymous = (await request(origin, '/api/session')).headers.getSetCookie()[0].split(';')[0];
    for (const [path, cookie] of [['/', header], ['/login', anonymous]]) {
      const html = await (await request(origin, path, { cookie })).text();
      assert.doesNotMatch(html, /<astro-island/, `${path} has no island`);
      const closure = scriptClosure(html);
      for (const chunk of react) assert.ok(!closure.has(chunk), `${path} must not load ${chunk}`);
    }
    // Control: the detector must see React on a page that does have an island.
    const transfer = await (await request(origin, '/transfer', { cookie: header })).text();
    assert.ok(react.some((chunk) => scriptClosure(transfer).has(chunk)), '/transfer loads React (control)');
  });

  test('pages without interactive islands load no React/ReactDOM chunk (Network)', async () => {
    const react = new Set(reactChunks());
    const { name, value } = await loginOverHttp(origin);
    const page = await openPage(chrome);
    try {
      const loaded = [];
      page.on((event) => {
        if (event.method === 'Network.requestWillBeSent') loaded.push(new URL(event.params.request.url).pathname);
      });
      await page.setCookie({ name, value, url: origin, secure: true, httpOnly: true, sameSite: 'Strict' });
      await page.navigate(`${origin}/`);
      await sleep(300);
      assert.ok(loaded.includes('/'), 'loaded the dashboard');
      const hits = loaded.filter((path) => react.has(path));
      assert.deepEqual(hits, [], 'React chunks requested on /');
    } finally {
      await page.close();
    }
  });

  test('logout works with JavaScript disabled', async () => {
    const { name, value, header } = await loginOverHttp(origin);
    const page = await openPage(chrome, { javascript: false });
    try {
      await page.setCookie({ name, value, url: origin, secure: true, httpOnly: true, sameSite: 'Strict' });
      await page.navigate(`${origin}/`);
      assert.equal(new URL(await page.currentUrl()).pathname, '/');
      const navigated = page.waitForEvent('Page.loadEventFired');
      await page.click('form.session button[type="submit"]');
      await navigated;
      assert.equal(new URL(await page.currentUrl()).pathname, '/login');
      assert.equal((await request(origin, '/api/dashboard', { cookie: header })).status, 401, 'old cookie is dead');
    } finally {
      await page.close();
    }
  });

  test('login works with JavaScript disabled', async () => {
    const page = await openPage(chrome, { javascript: false });
    try {
      await page.navigate(`${origin}/login`);
      const { root } = await page.send('DOM.getDocument', { depth: 0 });
      for (const [selector, text] of [['#username', 'demo'], ['#password', 'luxel-demo']]) {
        const { nodeId } = await page.send('DOM.querySelector', { nodeId: root.nodeId, selector });
        await page.send('DOM.focus', { nodeId });
        await page.send('Input.insertText', { text });
      }
      const navigated = page.waitForEvent('Page.loadEventFired');
      await page.click('form[action="/login"] button[type="submit"]');
      await navigated;
      assert.equal(new URL(await page.currentUrl()).pathname, '/');
    } finally {
      await page.close();
    }
  });
});

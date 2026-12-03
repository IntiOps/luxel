// Minimal Chrome DevTools Protocol client, no dependencies (Node 22+ WebSocket).
// Used by bench/bench.mjs and tests/*.test.mjs. CHROME_PATH overrides the binary.

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const defaultChrome = () =>
  process.env.CHROME_PATH ??
  (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');

/** Starts headless Chrome and connects to its browser target. */
export async function launchChrome({ port = 9333 } = {}) {
  const profile = mkdtempSync(join(tmpdir(), 'luxel-cdp-'));
  const chrome = spawn(
    defaultChrome(),
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  let version;
  for (let i = 0; i < 80 && !version; i += 1) {
    try {
      version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    } catch {
      await sleep(250);
    }
  }
  if (!version) {
    chrome.kill();
    throw new Error('Chrome did not start (set CHROME_PATH?)');
  }

  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let nextId = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.onmessage = (message) => {
    const data = JSON.parse(String(message.data));
    if (data.id !== undefined) {
      const entry = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) entry?.reject(new Error(`${entry.method}: ${data.error.message}`));
      else entry?.resolve(data.result);
    } else {
      for (const listener of listeners) listener(data);
    }
  };

  const cdp = {
    version: version.Browser,
    send(method, params = {}, sessionId) {
      const id = ++nextId;
      ws.send(JSON.stringify({ id, method, params, sessionId }));
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject, method }));
    },
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async close() {
      ws.close();
      chrome.kill();
      await sleep(300);
      rmSync(profile, { recursive: true, force: true });
    },
  };
  return cdp;
}

/**
 * A tab in a fresh browser context: its own cache, cookies and storage.
 * @param {Awaited<ReturnType<typeof launchChrome>>} cdp
 */
export async function openPage(cdp, { javascript = true } = {}) {
  const { browserContextId } = await cdp.send('Target.createBrowserContext', { disposeOnDetach: true });
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => cdp.send(method, params, sessionId);
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  if (!javascript) await send('Emulation.setScriptExecutionDisabled', { value: true });

  const waitForEvent = (method, timeoutMs = 30_000) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => {
        stop();
        resolve(null);
      }, timeoutMs);
      const stop = cdp.on((event) => {
        if (event.sessionId === sessionId && event.method === method) {
          clearTimeout(timer);
          stop();
          resolve(event.params);
        }
      });
    });

  const page = {
    sessionId,
    send,
    on: (listener) => cdp.on((event) => event.sessionId === sessionId && listener(event)),
    waitForEvent,
    async navigate(url) {
      const loaded = waitForEvent('Page.loadEventFired');
      await send('Page.navigate', { url });
      await loaded;
    },
    async evaluate(expression) {
      const { result, exceptionDetails } = await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (exceptionDetails) throw new Error(`evaluate: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
      return result.value;
    },
    async waitFor(expression, timeoutMs = 10_000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await page.evaluate(expression).catch(() => false)) return true;
        await sleep(50);
      }
      return false;
    },
    async currentUrl() {
      const { currentIndex, entries } = await send('Page.getNavigationHistory');
      return entries[currentIndex]?.url ?? '';
    },
    /** Clicks the element's centre with real input events (works without JS). */
    async click(selector) {
      const { root } = await send('DOM.getDocument', { depth: 0 });
      const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector });
      if (!nodeId) throw new Error(`click: ${selector} not found`);
      const { model } = await send('DOM.getBoxModel', { nodeId });
      const [x1, y1, , , x3, y3] = model.content;
      const x = (x1 + x3) / 2;
      const y = (y1 + y3) / 2;
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      }
    },
    async setCookie(cookie) {
      await send('Network.setCookie', cookie);
    },
    async close() {
      await cdp.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
    },
  };
  return page;
}

/**
 * Logs in over HTTP, exactly as the SPA does (GET /api/session, POST /api/login
 * with Origin + CSRF), and returns the session cookie. Same endpoint on both
 * v2 examples, so the benchmark does not depend on either UI.
 * @param {string} origin
 */
export async function loginOverHttp(origin) {
  const first = await fetch(`${origin}/api/session`);
  if (first.status !== 200) return null;
  const anonymous = (first.headers.getSetCookie()[0] ?? '').split(';')[0];
  const { csrfToken } = await first.json();
  const response = await fetch(`${origin}/api/login`, {
    method: 'POST',
    headers: {
      Origin: origin,
      Cookie: anonymous,
      'X-CSRF-Token': csrfToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ username: 'demo', password: 'luxel-demo' }),
  });
  if (response.status !== 200) throw new Error(`login failed: HTTP ${response.status}`);
  const setCookie = response.headers.getSetCookie()[0] ?? '';
  const [pair] = setCookie.split(';');
  const index = pair.indexOf('=');
  return { name: pair.slice(0, index), value: pair.slice(index + 1), header: pair, csrfToken: (await response.json()).csrfToken };
}

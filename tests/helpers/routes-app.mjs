// Sprint 12.3 (C5): the route-table fixture (tests/fixtures/routes-app) as a test app. Copied into a
// directory inside the repository (so `@luxel-framework/*` resolves to the workspace packages, as built) and
// built with the compiler; plus a raw HTTP client, because `fetch` normalizes a path before it is sent
// and these tests need the path on the wire to be exactly the one written.
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { buildProject, writeBuild } from '@luxel-framework/compiler';

export const ROOT = join(import.meta.dirname, '..', '..');
export const FIXTURE = join(ROOT, 'tests', 'fixtures', 'routes-app');

/** A fresh copy of the fixture under `tmp`; `change(dir)` may edit it before the build. */
export function copyRoutesApp(tmp, change) {
  mkdirSync(tmp, { recursive: true });
  const dir = mkdtempSync(join(tmp, 'app-'));
  cpSync(FIXTURE, dir, { recursive: true });
  change?.(dir);
  return dir;
}

/** Copies and builds; writes the outputs when the build passes. */
export async function buildRoutesApp(tmp, change) {
  const dir = copyRoutesApp(tmp, change);
  const result = await buildProject({ root: dir });
  if (result.ok) writeBuild(result);
  return { dir, result, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

export const errorsOf = (result) => result.diagnostics.filter((d) => d.severity === 'error');

/**
 * One request with the request target written as given (no normalization), on a new connection.
 * Resolves with the status, the headers and the body as text.
 */
export function rawGet(port, target, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method: 'GET', path: target, headers: { Host: `127.0.0.1:${port}`, ...headers }, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

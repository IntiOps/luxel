// 04-vanilla has two pages; "/" (where the login form lands) goes to Scenario A.
import { getSession } from '../shared/server/session.mjs';

/** @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res */
export async function handle(req, res) {
  if ((req.url ?? '/').split('?')[0] !== '/' || req.method !== 'GET') return false;
  const signedIn = Boolean(getSession(req.headers.cookie)?.user);
  res.writeHead(302, { Location: signedIn ? '/secure-transfer' : '/login', 'Cache-Control': 'no-store', 'Content-Length': 0 });
  res.end();
  return true;
}

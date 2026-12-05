// Sprint 13.5 (H-GATEWAY-ID): a gateway stand-in for the Keycloak test. It does what Envoy Gateway's
// OIDC filter (or oauth2-proxy, or Cloudflare Access) does in front of luxel-host:
//   - a request without the gateway's own session is redirected to the provider (authorization code
//     flow with PKCE S256 and a state);
//   - the callback exchanges the code for tokens (confidential client) and sets the gateway's cookie;
//   - every other request is forwarded to luxel-host with the ACCESS token in the configured header
//     (`Authorization: Bearer`, `X-Forwarded-Access-Token` or `Cf-Access-Jwt-Assertion`), plus the
//     `X-User-Id` / `X-Actor` headers the pilot's Envoy sends; what the client sent in those headers is
//     dropped;
//   - an access token about to expire is renewed with the refresh token (same subject).
// Test controls: `control.forward` (false: forward no token, as a misrouted request), `control.renew`
// (false: keep forwarding the token as it is, past its expiry), `renewNow(sessionCookie)`.
// It never logs a token.
import { createHash, randomBytes } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';

const GW_COOKIE = 'gw_session';

export async function startOidcProxy({ header, clientId, clientSecret }) {
  const sessions = new Map();
  const pending = new Map();
  const control = { forward: true, renew: true, target: '', issuer: '' };
  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(502).end();
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const callback = `${origin}/oauth2/callback`;

  const cookieOf = (req, name) => (req.headers.cookie ?? '').split(';').map((p) => p.trim()).find((p) => p.startsWith(`${name}=`))?.slice(name.length + 1);
  const claimsOf = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  const tokenCall = async (form) => {
    const response = await fetch(`${control.issuer}/protocol/openid-connect/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...form }) });
    if (!response.ok) throw new Error(`token endpoint: HTTP ${response.status}`);
    const body = await response.json();
    return { access: body.access_token, refresh: body.refresh_token, expiresAt: claimsOf(body.access_token).exp * 1000 };
  };
  const renew = async (session) => Object.assign(session, await tokenCall({ grant_type: 'refresh_token', refresh_token: session.refresh }));

  async function handle(req, res) {
    const url = new URL(req.url ?? '/', origin);
    if (url.pathname === '/oauth2/callback') {
      const flow = pending.get(url.searchParams.get('state') ?? '');
      if (!flow) return res.writeHead(400).end('unknown state');
      pending.delete(url.searchParams.get('state'));
      const tokens = await tokenCall({ grant_type: 'authorization_code', code: url.searchParams.get('code') ?? '', redirect_uri: callback, code_verifier: flow.verifier });
      const id = randomBytes(24).toString('base64url');
      sessions.set(id, tokens);
      return res.writeHead(302, { Location: flow.returnTo, 'Set-Cookie': `${GW_COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax` }).end();
    }
    const session = sessions.get(cookieOf(req, GW_COOKIE) ?? '');
    if (!session) {
      const state = randomBytes(16).toString('base64url');
      const verifier = randomBytes(32).toString('base64url');
      pending.set(state, { verifier, returnTo: url.pathname + url.search });
      const auth = new URL(`${control.issuer}/protocol/openid-connect/auth`);
      for (const [k, v] of Object.entries({ client_id: clientId, redirect_uri: callback, response_type: 'code', scope: 'openid', state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' })) auth.searchParams.set(k, v);
      return res.writeHead(302, { Location: auth.href }).end();
    }
    if (control.renew && session.expiresAt - Date.now() < 3_000) await renew(session);
    const target = new URL(control.target);
    // As a gateway does: the public Host is kept (luxel-host compares Origin with it), and the client's
    // address and scheme are forwarded (what the client sent in those headers is replaced).
    const headers = { ...req.headers, 'x-forwarded-for': req.socket.remoteAddress ?? '', 'x-forwarded-proto': 'http' };
    for (const name of ['authorization', 'x-forwarded-access-token', 'cf-access-jwt-assertion', 'x-user-id', 'x-actor']) delete headers[name];
    // The gateway's own cookie does not go upstream.
    const upstreamCookie = (req.headers.cookie ?? '').split(';').map((p) => p.trim()).filter((p) => p && !p.startsWith(`${GW_COOKIE}=`)).join('; ');
    if (upstreamCookie) headers.cookie = upstreamCookie;
    else delete headers.cookie;
    if (control.forward) {
      headers[header] = header === 'authorization' ? `Bearer ${session.access}` : session.access;
      const claims = claimsOf(session.access);
      headers['x-user-id'] = String(claims.preferred_username ?? '');
      headers['x-actor'] = String(claims.preferred_username ?? '');
    }
    await new Promise((done, fail) => {
      const upstream = httpRequest({ host: target.hostname, port: target.port, path: req.url, method: req.method, headers }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
        answer.on('end', done);
      });
      upstream.on('error', fail);
      req.pipe(upstream);
    });
  }

  return {
    origin,
    callback,
    control,
    /** The access token the gateway holds for the session in this gateway cookie (for assertions only). */
    tokenOf: (gwCookie) => sessions.get(gwCookie)?.access,
    renewNow: async (gwCookie) => renew(sessions.get(gwCookie)),
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

/** A user agent with a cookie jar per origin that follows redirects (and posts Keycloak's login form). */
export function userAgent() {
  const jars = new Map();
  const jarOf = (origin) => jars.get(origin) ?? jars.set(origin, new Map()).get(origin);
  const store = (origin, setCookie) => {
    for (const line of [setCookie ?? []].flat()) {
      const [pair, ...attrs] = line.split(';');
      const at = pair.indexOf('=');
      const name = pair.slice(0, at).trim();
      const value = pair.slice(at + 1).trim();
      if (value === '' || attrs.some((a) => /^\s*max-age=0\s*$/i.test(a))) jarOf(origin).delete(name);
      else jarOf(origin).set(name, value);
    }
  };
  const cookieHeader = (origin) => [...jarOf(origin)].map(([k, v]) => `${k}=${v}`).join('; ');
  async function request(href, { method = 'GET', headers = {}, body } = {}) {
    const url = new URL(href);
    const response = await new Promise((resolve, reject) => {
      const r = httpRequest({ host: url.hostname, port: url.port, path: url.pathname + url.search, method, headers: { ...headers, ...(cookieHeader(url.origin) ? { Cookie: cookieHeader(url.origin) } : {}), ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8'), url: href }));
      });
      r.on('error', reject);
      r.end(body);
    });
    store(url.origin, response.headers['set-cookie']);
    return response;
  }
  async function follow(href, options = {}, hops = 0) {
    const response = await request(href, options);
    if (response.status >= 300 && response.status < 400 && response.headers.location && hops < 10) return follow(new URL(response.headers.location, href).href, {}, hops + 1);
    return response;
  }
  return {
    request,
    follow,
    cookie: (origin, name) => jarOf(origin).get(name),
    setCookie: (origin, name, value) => jarOf(origin).set(name, value),
    /** Signs in on Keycloak's login page reached by `start` (a URL behind the gateway); returns the final page. */
    async signIn(start, username, password) {
      const login = await follow(start);
      const action = /<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"/.exec(login.text)?.[1];
      if (!action) throw new Error(`no Keycloak login form (HTTP ${login.status})`);
      const href = action.replaceAll('&amp;', '&');
      const posted = await request(href, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ username, password, credentialId: '' }).toString() });
      if (!(posted.status >= 300 && posted.status < 400)) throw new Error(`Keycloak refused the sign-in (HTTP ${posted.status})`);
      return follow(new URL(posted.headers.location, href).href);
    },
  };
}

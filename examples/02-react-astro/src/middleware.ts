import { defineMiddleware } from 'astro:middleware';
import { createAnonymousSession, getSession, sessionCookie } from '../../shared/server/session.mjs';

const PUBLIC_PATHS = new Set(['/login']);

/** A redirect with no body: nothing about the page leaks before login. */
const redirect = (location: string): Response =>
  new Response(null, { status: 302, headers: { Location: location, 'Cache-Control': 'no-store' } });

/**
 * Runs before any page renders. Protected pages need an authenticated session,
 * otherwise 302 to /login. Public pages (/login) get an anonymous session so
 * their form carries a CSRF token. Every rendered page is private, no-store.
 */
export const onRequest = defineMiddleware(async (context, next) => {
  const path = context.url.pathname.replace(/\/+$/, '') || '/';
  let session = getSession(context.request.headers.get('cookie'));

  if (PUBLIC_PATHS.has(path)) {
    if (session?.user) return redirect('/');
  } else if (!session?.user) {
    return redirect('/login');
  }

  let setCookie: string | null = null;
  if (!session) {
    session = createAnonymousSession();
    setCookie = sessionCookie(session);
  }
  context.locals.session = session;

  const response = await next();
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.append('Vary', 'Cookie');
  if (setCookie) response.headers.append('Set-Cookie', setCookie);
  return response;
});

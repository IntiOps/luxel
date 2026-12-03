# ADR-055 — An optimized Next.js baseline for the pilot application (H-NEXT-RSC), and why it is fair

- Status: accepted, written before any measurement of it (Sprint 12, Step 4).
- Code: the pilot's Next.js baseline (not published) (built by a separate agent asked to work as a Next.js
  expert; reviewed here). Not published (it is part of the pilot application measurement harness).

## Context

Sprints 9–11 compared the pilot application on Luxel with the pilot application's own Next.js frontend (`a commit in the private pilot repository`), which proxies every
data call through Next.js and renders on the client. H-NEXT-RSC asks whether Luxel also beats a Next.js
app written the way an expert would write it today, on what matters to a business application: the
JavaScript downloaded, the time to finish a task, the largest contentful paint and the total CPU per view.

## Decision

The baseline implements three the pilot application screens in Next.js 16.4.6 (App Router, React 19.3.1), against the
same FastAPI backend (`a commit in the private pilot repository`), the same database and the same synthetic seed as the pilot application on Luxel:
login, the agencies list with search and pages, and the agency detail.

What makes it an optimized, fair implementation (each checked in the code):

- **Server Components read the data on the server**, server to server, with the token in an
  HttpOnly `__Host-` cookie: no API route, no rewrite, no client-side fetching. One backend read per
  screen, from the same view endpoints the Luxel pilot reads (`/aegis-api/v1/views/*`): the same SQL, the
  same pagination (20 rows), the same labels.
- **Login and logout are Server Actions**; the login response already carries the first page (one
  round trip) and both work without JavaScript.
- **Search and pages are GET forms over `searchParams`** (`next/form`): a read, a shareable URL, only
  the page's server payload per submit.
- **One client component** (the login form's pending label and inline error).
- **No link prefetch**: the 20 "Open" links would otherwise start 20 server renders per list view.
- **No Suspense fallback or `loading.tsx`**: each screen is one fast read; React holds streamed content
  up to 300 ms behind a fallback, so a single pass paints the data first.
- **One small stylesheet inlined in `<head>`** (`experimental.inlineCss`), allowed by a hash in the CSP.
- **The same security headers as Luxel** (CSP with a per-request nonce and `strict-dynamic`, Trusted
  Types, COOP, CORP, nosniff, `frame-ancestors 'none'`, X-Frame-Options, Referrer-Policy,
  Permissions-Policy, HSTS) on pages and static files.
- **Production build** (`next build --webpack`, standalone output, `node server.js`), served the way
  the pilot application's own Next.js is measured; exact versions and a lockfile.

Two deliberate departures from Luxel's settings, forced by Next.js 16.4.6, both in the baseline's README:
the build uses webpack (Turbopack's runtime loads chunks in a way Trusted Types blocks), and
`Referrer-Policy` is `same-origin` (with `no-referrer` browsers send `Origin: null` on form posts and
Next.js refuses the Server Action as a possible CSRF).

The review checked: no client data fetching (`lib/backend.ts` runs only on the server), the cookie
attributes, the headers (the agent's smoke test asserts the 10 items), and that the screens show the
same rows and texts as the Luxel pilot's. The smoke test passed 17/17 against a local backend.

## Asymmetries the measurement must keep in mind

- **Opening an agency costs the Luxel pilot more**: its "Open" is an event that writes the selection to
  PostgreSQL (`POST /aegis-api/v1/events/agency.select`) before reading the view; the baseline reads one URL.
  The pilot also keeps the search and the page in the server session (events), the baseline in the URL.
- **The first screen after login differs**: the pilot lands on its dashboard, the baseline on the
  agencies list. The login task is therefore "submit the credentials → the first screen of each with
  its data visible"; both are reported with which screen it was.
- **Login endpoints differ** (`/auth/login` here, the pilot's session route there); both run the same
  bcrypt check and token creation.
- **The pilot application's Next.js (`a commit in the private pilot repository`) has no agency detail screen**; the baseline follows the pilot's copy.

These favour the baseline where they matter (fewer writes, one fewer backend call per "Open"); they are
reported beside the numbers, not corrected.

## Consequences

- H-NEXT-RSC is measured with the Sprint 12 methods (FCP/LCP, task time, Event Timing, total CPU by
  cgroups) on the same machine, isolated, ≥ 20 runs per target.
- The baseline is not published: it reads the pilot application's backend routes.

# Migrating from React and Next.js

Luxel views look like JSX, but the mental model is the opposite of a client-side React app. In React the
browser holds state, fetches data and computes what to show. In Luxel the server holds state, computes
everything and fills a compiled template; the browser shows it and sends events.

This page maps React habits to Luxel, then walks through four screens of a real application, the pilot application
(distribution and consignment of publications), that exists both as a Next.js app and as a Luxel pilot.
The excerpts are real code, shortened. Data values are placeholders.

For the mistakes React developers typically make in Luxel, each with its diagnostic, see
[react-mistakes.md](react-mistakes.md).

## Mapping table

| React / Next.js | Luxel | Notes |
|---|---|---|
| `useState` for server data | A state path in the contract, `bind` in the view | No hooks at all (`LUXEL-E003`). The view runs once, at build time |
| `useState` for form inputs (controlled inputs) | `<Field name>` | The typed value lives in the input; the action sends it. `onSuccess={{ clear }}` replaces `setForm(EMPTY)` |
| `useEffect(() => { fetch… }, [])` on mount | `defineLoad` | Runs on the server per request; the page arrives complete. No loading state |
| `fetch` / a server action in an event handler | `<Action event>` + `defineEvent` | One endpoint, `POST /_luxel/event`; the runtime sends it |
| `onClick`, `onChange`, `onSubmit` | `<Action event>`; `changeEvent` on row collections | Function props are `LUXEL-E001` |
| Props | Props of your own helper components, evaluated at build time | Static only. Per-user data comes through `bind` |
| `items.map(...)` over fetched data | `<Collection bind itemKey maxItems>` | The item template runs once with placeholders |
| `items.map(...)` over a constant array | `.map()` in the view | Fine: it runs at build time |
| `key` | `itemKey` on `Collection` | `LUXEL-E008` without it |
| `{cond && <X />}` on data | The server decides: an empty text, an empty collection, a `status` field with `stateClasses`, `disabled: true` on an item, or another view | `cond && <X />` works only for conditions known at build time |
| Loading spinners, `disabled={saving}` | `busyLabel`, `busyClassName` on `Action` | The runtime drops a second click while a write is in flight; a newer read of the same zone replaces a pending read, and a read of another zone waits for it |
| Error banners from `catch` | `<Status>` + `ctx.reject` | The server's message, in the action's status zone |
| Client-side validation | `ctx.reject('VALIDATION', ctx.message(…))` in the handler | `required`, `maxLength`, integer bounds and dates are also re-checked by the framework |
| `Intl.NumberFormat` / `toLocaleString` in the component | `money()`, `date()`, `quantity()` leaves | The host formats; money is integer cents |
| `style={{…}}`, inline styles | `className` + your stylesheet | `LUXEL-E010`; the CSP forbids inline styles |
| `<div>`, `<button>`, any HTML | `Stack`, `Row`, `Text`, `Action`… | `LUXEL-E004` |
| `dangerouslySetInnerHTML` | None | Text is always text |
| A chart library computing scales | `Chart`, `Bar`, with the scale from the server | See [Charts](charts.md) |
| File-based routing (`app/agencias/page.tsx`) | One file per view (`src/views/agencies.view.tsx`), served at `/<variant>/<view>`, or at the static `path` it declares ([Routes](concepts.md#routes)) | No route parameters yet (below) |
| `<Link href="/orders">` to a fixed page | `<Link to="orders">` (Sprint 12.1): a plain `<a href>` fixed at build time | No query, parameter or other site |
| `router.push` after something happens | An `Action` whose handler returns `ctx.navigate('view')` | Navigation after an event is the server's |
| `useParams`, `/agencias/[id]` | A selection kept by the server (an event with `param` stores it, then `navigate`) | Views have no route parameter today |
| API routes (`app/api/.../route.ts`) | `defineEvent` handlers | No endpoint per resource |
| Middleware auth, redirects | `views.<id>.loginView`, `whenAuthenticated`, contract policies (`allow`, `publicEvent`) | Deny by default |
| Checking ownership in an API route | Scope functions (`bindings.scopes`) + `refs` | An id of another user answers like an unknown id |
| A token in `localStorage`, an auth context | `ctx.signIn` / `ctx.signOut`; an `HttpOnly` `__Host-` cookie | Nothing in browser storage; handlers never touch cookies |
| A sign-out button with an `onClick` | `<Logout to="login">Sign out</Logout>` (Sprint 12.3): a same-origin form | It works without JavaScript; one destination per app, fixed at build time |
| SWR / React Query revalidation | `<Action poll>` + `views.<id>.pollMs` | No push |
| Suspense / streaming | `views.<id>.stream` (early send), off by default | |

## Example 1: sign-in

### Before (Next.js)

```tsx
"use client";
export default function LoginPage() {
  const { login } = useAuth();
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [cargando, setCargando] = useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setCargando(true);
    try {
      await login(username, password);
      router.replace("/");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo iniciar sesión.");
    } finally {
      setCargando(false);
    }
  }

  return (
    <form className="card login-card" onSubmit={handleSubmit}>
      {error && <p className="error-banner">{error}</p>}
      <label className="field">
        Usuario
        <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} required />
      </label>
      {/* ...password, same shape */}
      <button type="submit" className="btn" disabled={cargando} style={{ width: "100%", marginTop: 8 }}>
        {cargando ? "Ingresando…" : "Ingresar"}
      </button>
    </form>
  );
}
```

Behind it, an auth context reads a token from `localStorage`, calls the API to load the current user,
and redirects in a `useEffect`.

### After (Luxel)

The view (from the pilot, without its branding panel):

```tsx
export default function Login() {
  return <View title="Sign in" dataClass="internal" className="login-page">
    <Stack as="form" className="login-form">
      <Field name="username" label="Username" maxLength={50} required autoComplete="username" />
      <Field name="password" label="Password" type="password" maxLength={128} required autoComplete="current-password" />
      <Action id="submit" event="session.login" status="result" busyLabel="Signing in…" className="login-submit">Sign in</Action>
    </Stack>
    <Status id="result" className="login-status" errorClassName="login-status-error" successClassName="login-status-success" />
  </View>;
}
```

The contract and the routing. (The pilot predates static views: it declared
`login: { public: true, whenAuthenticated: 'dashboard' }` and `publicEvent()`. The version below is a
static login, as in the `create-luxel` template, which declares it in a screen file.)

```ts
// server/contract.ts
login: {
  state: {},
  events: { 'session.login': publicEvent({ effect: 'read' }) },
  messages: { invalid: 'Wrong username or password.' },
},
```

```ts
// luxel.config.ts
views: {
  login: { public: true, static: true, identity: 'username' },
  agencies: { loginView: 'login' },
},
```

The handler (with `defineEvent`; `backend` stands for your user service):

```ts
export const login = defineEvent(events.sessionLogin, async ({ username, password }, ctx) => {
  const user = await backend.checkCredentials(username, password);
  if (!user) return ctx.reject('VALIDATION', ctx.message('invalid'));
  return ctx.signIn({ userId: user.id, roles: [user.role] }).navigate('dashboard');
});
```

What went away: four `useState`s, the submit handler, the loading and error state, the redirect logic,
and the token in `localStorage`. The busy label and the error message are declared. The session is an
`HttpOnly` cookie the framework sets after `ctx.signIn`, with a new id. With `static: true` the sign-in
page is the same for everyone and opens no session until the sign-in succeeds
([Sessions](sessions.md#static-public-views)).

## Example 2: a searchable, paginated list

### Before (Next.js)

```tsx
const [agencias, setAgencias] = useState<AgenciaListItem[]>([]);
const [filtroNombre, setFiltroNombre] = useState("");
const [filtroEstado, setFiltroEstado] = useState<Estado | "">("");

async function cargarAgencias() {
  setCargando(true);
  try {
    const data = await listarAgencias({ nombre: filtroNombre || undefined, estado: filtroEstado || undefined });
    const ordenado = [...data].sort((a, b) => (a.estado === b.estado ? 0 : a.estado === "ACTIVO" ? -1 : 1));
    setAgencias(ordenado);
  } catch (err) { /* setError(...) */ } finally { setCargando(false); }
}

useEffect(() => { cargarAgencias(); }, [filtroEstado]);

// ...
<tbody>
  {agencias.map((agencia) => (
    <tr key={agencia.id}>
      <td>{agencia.codigo}</td>
      <td>{agencia.nombre}</td>
      <td>{agencia.propietario ?? "—"}</td>
      <td>
        <span className={`badge ${agencia.estado === "ACTIVO" ? "badge-ok" : "badge-off"}`}>
          {agencia.estado === "ACTIVO" ? "Activa" : "Inactiva"}
        </span>
      </td>
      <td><button onClick={() => abrirEdicion(agencia)}>Editar</button></td>
    </tr>
  ))}
</tbody>
```

The browser fetches, sorts, picks a fallback for empty values, chooses the badge class and its label.

### After (Luxel)

The view (from the pilot, shortened):

```tsx
<Stack as="form" className="agency-filters">
  <Field name="query" label="Search agencies" maxLength={80} autoComplete="off" />
  <Select name="status" label="Status" options="agencies.statuses" />
  <Action id="search" event="agencies.search" status="result" className="button">Apply filters</Action>
</Stack>
<Row className="agency-register-meta">
  <Text id="results-label">Agencies</Text><Text bind="agencies.total" />
  <Text id="page-label">Page</Text><Text bind="agencies.page" />
</Row>
<Stack as="table" className="agency-table">
  <Stack as="thead"><Stack as="tr">
    <Text as="th" id="code-heading">Code</Text>
    <Text as="th" id="name-heading">Agency</Text>
    <Text as="th" id="owner-heading">Owner</Text>
    <Text as="th" id="status-heading">Status</Text>
    <Text as="th" id="actions-heading">Details</Text>
  </Stack></Stack>
  <Collection bind="agencies.items" itemKey="id" label="Agencies" maxItems={30} as="tbody">
    {(agency) => <Stack as="tr">
      <Text as="td">{agency.code}</Text>
      <Text as="td">{agency.name}</Text>
      <Text as="td">{agency.owner}</Text>
      <Text as="td">{agency.status}</Text>
      <Stack as="td"><Action event="agency.select" param={agency.id} status="result">Open</Action></Stack>
    </Stack>}
  </Collection>
</Stack>
<Row className="agency-pager">
  <Action id="previous" event="agencies.previous" status="result">Previous page</Action>
  <Action id="next" event="agencies.next" status="result">Next page</Action>
</Row>
<Status id="result" className="status" />
```

The contract (from the pilot):

```ts
agencies: {
  state: {
    agencies: {
      items: collection({ key: 'id', fields: { code: text(), name: text(), owner: text(), agent: text(), phone: text(), status: text() } }),
      total: text(),
      page: text(),
      statuses: options({ max: 3 }),
    },
  },
  events: {
    'agencies.search': allow(staff, { effect: 'read', refs: { status: LOCAL } }),
    'agencies.next': allow(staff, { effect: 'read' }),
    'agencies.previous': allow(staff, { effect: 'read' }),
    'agency.select': allow(staff, { effect: 'read', refs: { param: 'agency' } }),
  },
},
```

The handler. The pilot's server code is a hand-written adapter that forwards each event to the existing
backend. Written with `defineEvent`, the search looks like this (`backend` and `Db` are placeholders for
your data layer):

```ts
const STATUS = { all: 'ALL', activo: 'ACTIVO', inactivo: 'INACTIVO' } as const;

export const agenciesSearch = defineEvent(events.agenciesSearch, async ({ query, status }, ctx) => {
  const filter = STATUS[status as keyof typeof STATUS];
  if (!filter) return ctx.reject('VALIDATION', 'Invalid search.');
  const page = await backend.agencies(ctx.tx as Db, { query: query.trim(), status: filter, page: 1 });
  return ctx
    .set('agencies.items', page.rows.map((a) => ({
      id: String(a.id), code: a.code, name: a.name, owner: a.owner ?? '—', agent: a.agent ?? '—',
      phone: a.phone ?? '—', status: a.active ? 'Active' : 'Inactive',
    })))
    .set('agencies.total', String(page.total))
    .set('agencies.page', String(page.number))
    .version(page.version);
});
```

What changed:

- Sorting, the `—` fallback and the status label moved to the server. The template only places fields.
- The status filter is a `Select` whose options the server sends; its key is mapped back to a closed list
  and anything else is refused.
- "Open" sends the row's id as `param`; the `agency` scope function re-checks it against the session
  before the handler runs.
- There is no `/agencias/[id]` route: Luxel views have no route parameter yet. The pilot's `agency.select`
  stores the selection on the server and navigates to the detail view. The selection only chooses what the
  detail page shows: every action on the agency carries its id (`param={agency.id}` with a scope reference),
  because all tabs share the session ([two tabs and one session](views.md#two-tabs-and-one-session)).
- With a status badge, the server would send a `status(['active', 'inactive'])` field and the template
  would map it to classes with `stateClasses` (see [Collections](collections.md#what-you-can-do-with-an-item-field)).

## Example 3: a form validated on the server

### Before (Next.js)

```tsx
async function handleSubmit(event: React.FormEvent) {
  event.preventDefault();
  if (!form.nombre.trim()) {
    setError("El nombre es obligatorio.");
    return;
  }
  setGuardando(true);
  try {
    if (editandoId) await actualizarAgencia(editandoId, form);
    else await crearAgencia(form);
    await cargarAgencias();
    setVista("lista");
  } catch (err) {
    setError(err instanceof ApiError ? err.message : "No se pudo guardar la agencia.");
  } finally {
    setGuardando(false);
  }
}

<label className="field">
  Nombre *
  <input className="input" value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })} required />
</label>
```

### After (Luxel)

The view (from the pilot, shortened to three fields):

```tsx
<Text bind="agencyForm.title" as="h1" className="workspace-title" />
<Stack className="agency-field"><Field name="name" label="Agency name" maxLength={150} required autoComplete="off" /></Stack>
<Stack className="agency-field"><Field name="owner" label="Owner" maxLength={150} autoComplete="off" /></Stack>
<Stack className="agency-field"><Field name="phone" label="Phone" maxLength={20} /></Stack>
<Row className="controls agency-form-actions">
  <Action id="save" event="agency.save" fields={['name', 'owner', 'phone']} status="result" busyLabel="Saving…" className="button">Save changes</Action>
  <Action id="cancel" event="agency.cancel" status="result" className="button button-secondary">Cancel</Action>
</Row>
<Status id="result" className="status agency-form-status" />
```

The handler (`backend`, `Db` and the `nameRequired` message are placeholders):

```ts
export const agencySave = defineEvent(events.agencySave, async ({ name, owner, phone }, ctx) => {
  const clean = name.trim();
  if (clean === '') return ctx.reject('VALIDATION', ctx.message('nameRequired'));
  await backend.saveAgency(ctx.tx as Db, { name: clean, owner: owner.trim(), phone: phone.trim() });
  return ctx.navigate('agencies');
});
```

`agency.save` is a write, so since 0.2.0-beta.1 the form's view declares a `lockScope` next to `load` and
`events` (`'user'` or `'view'`; see [Server](server.md#the-lock-scope-required)). The handler does not read the
version: the runtime sends the one the page last read and the server compares it before the handler runs.

What changed: the controlled inputs, the client-side check and the saving flag are gone. The rule that
the name is required lives in one place, the server, and its message is a template in the contract. A
title that differs between "New agency" and "Edit agency" is a bound text the server fills
(`agencyForm.title`), not a ternary in the view.

## Example 4: a bar chart

### Before (Next.js)

```tsx
export default function BarChart({ data, valueFormatter = (v) => String(v) }) {
  const max = Math.max(...data.map((d) => d.value), 1);
  return (
    <div style={{ display: "flex", alignItems: "flex-end", gap: 16, height: 240 }}>
      {data.map((d, index) => (
        <div key={`${d.label}-${index}`} style={{ flex: 1, height: "100%" }}>
          <strong>{valueFormatter(d.value)}</strong>
          <div style={{ height: `${Math.max((d.value / max) * 100, 2)}%`, background: d.color ?? "var(--blue)" }} />
          <span title={d.label}>{d.label}</span>
        </div>
      ))}
    </div>
  );
}
```

The browser computes the maximum, each percentage and each formatted amount, and writes inline styles.

### After (Luxel)

```tsx
<Collection bind="report.months" itemKey="id" maxItems={12} as="ul" label="Pending by month" className="bars">
  {(m) => (
    <Stack as="li" className="bars__item">
      <Text as="span" className="bars__value">{m.shown}</Text>
      <Bar value={m.amount} scale={m.scale} vertical className="bars__track" barClassName="bars__bar" />
      <Text as="span" className="bars__label">{m.label}</Text>
    </Stack>
  )}
</Collection>
```

```ts
// contract
months: collection({ key: 'id', fields: {
  label: text(),
  amount: number({ min: 0, max: 1_000_000_000_00 }),
  scale: number({ min: 1, max: 1_000_000_000_00 }),
  shown: money(),
} }),
```

```ts
// load: the maximum is computed with the values, on the server
const max = Math.max(1, ...rows.map((r) => r.cents));
'report.months': rows.map((r, i) => ({ id: `m${i + 1}`, label: r.label, amount: r.cents, scale: max, shown: r.cents })),
```

What changed: the maximum and the formatted amounts come from the server, sizes are expressed in SVG
units of the scale, and styles live in the stylesheet. The amount is shown as text next to each bar.
(The pilot's report screens were not migrated; this example follows the lab's charts.)

## What the migration costs

Be honest with yourself about these before you start:

- **A server handler for every value.** Every number, label, total and format the page shows is computed
  in a `defineLoad` or `defineEvent`. Logic that lived in components (sorting, fallbacks, labels, badge
  choices, percentages) moves to the server.
- **A round trip per recalculation.** A line total, a running sum or a filter result is recomputed by the
  server when a field is left or an action is sent. In the project's measurements that was about 165 ms on
  a 4G profile. There are no instant client-side updates.
- **Reads are events.** A page change, a search or a sort is a POST with its security context, slightly
  larger than a GET with a query string.
- **No route parameters yet.** Detail pages are reached through a selection kept on the server.
- **A smaller vocabulary.** A closed set of components; no arbitrary HTML, no third-party React
  components, no inline styles, no custom chart types.
- **Polling, not push**, for data that changes on the server.
- **Row select options are fixed per page**: they cannot change with server events.
- **One language per page**, no language switcher.

What you get back is a page that arrives complete, an interactive page without hydration, no app
JavaScript in the browser, and every rule in one place on the server. In the project's the pilot application
measurements the Luxel pilot was interactive sooner and downloaded far less JavaScript on the screens
that read data, but its sign-in page used more server CPU than Next.js's prerendered one; static public
views were added to address that. Every server CPU figure of those measurements is the cost of a
single-user cold page view: it covers no interaction (a search, a page change, a write), and nothing
has been measured with concurrent users. The numbers and their conditions are in [docs/claims.md](../claims.md).

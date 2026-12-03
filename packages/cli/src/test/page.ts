// `luxel test` (Sprint 12.3, ADR-061 §5): a page of the app as a screen test holds it. No browser:
// the page is requested from the real host over loopback HTTP, its HTML is parsed, and the runtime's
// own core (createRuntime, Context, the HTTP transport of @luxel-framework/runtime) resumes it and sends its
// events, with a renderer that reads the parsed tree (model.ts). The harness adds what a browser
// adds around the runtime: the cookies, the navigation and the request headers.
//
// A test addresses a page by what a person sees: fields, actions and collections by their label,
// status and text zones by their id. Nothing can be read or pressed that the compiled view does not
// have, and an event leaves only through an action of the page, with the inputs of its form.
import { request } from 'node:http';
import { LOGOUT_ACTION as LOGOUT_PATH, logoutZones } from '@luxel-framework/check/markup';
import type { EventDecl, StaticManifest, ZoneDecl, ZoneKind } from '@luxel-framework/protocol';
import { type Context, type ContextSpec, createHttpTransport, createRuntime, type Runtime } from '@luxel-framework/runtime';
import { REMOVE_VARIABLE, ScreenTestError } from './app.js';
import { attribute, descendants, type PageElement, readPage } from './document.js';
import type { TestHost } from './host.js';
import { modelHost, type PageModel, modelRenderer } from './model.js';
import { removeFromPage, transportWithout } from './mutate.js';

/** A zone by its label (what the page shows), or by its id when two share a label. */
export type ZoneSelector = string | { zone: string };

/** A screen: its id, the generated `views.<id>` reference, or a screen object registered by the server. */
export type ScreenRef = string | { readonly view: string } | { readonly id: string };

export interface PressResult {
  /**
   * How the event ended: `applied` (the answer's changes are in the page), `resync` (the page asked
   * for its whole state again), an error code of the server (`VALIDATION`, `FORBIDDEN`,
   * `RATE_LIMITED`, …), `network-error` or `protocol-error`.
   */
  outcome: string;
}

export interface RowModel {
  key: string;
  /** The item's texts, in the order the view writes them (one for a plain item). */
  cells: string[];
  disabled: boolean;
  /** The labels of the row's buttons (none for a plain item, which is its own button or text). */
  actions: string[];
}

export interface FieldModel {
  label: string;
  value: string;
  disabled: boolean;
  type: string;
  maxLength: number;
  required: boolean;
}

export interface ActionModel {
  label: string;
  disabled: boolean;
}

interface Shown {
  viewId: string;
  path: string;
  title: string;
  runtime: Runtime;
  context: Context;
  manifest: StaticManifest;
  model: PageModel;
  /** The zones of the page's sign-out forms (`<Logout>`): browser forms, not actions of the manifest. */
  signOut: ReadonlySet<string>;
}

const REDIRECTS = 5;
const WHAT: Partial<Record<ZoneKind, string>> = { input: 'field', action: 'action', collection: 'collection', status: 'status zone', text: 'text zone', money: 'text zone' };

export function screenId(screen: ScreenRef): string {
  const id = typeof screen === 'string' ? screen : 'view' in screen ? screen.view : screen.id;
  if (typeof id !== 'string' || id === '') throw new ScreenTestError('open(): pass a screen id, a `views.<id>` reference of .luxel/server.ts, or a screen');
  return id;
}

export class Page {
  readonly #host: TestHost;
  readonly #variant: string;
  readonly #cookies = new Map<string, string>();
  #shown: Shown | null = null;
  #navigation: string | null = null;

  /** Pages are opened with `open()`. */
  constructor(host: TestHost, variant: string, cookie?: string) {
    this.#host = host;
    this.#variant = variant;
    if (cookie) this.#keep([cookie]);
  }

  /* ── what a browser adds around the runtime ───────────────────────── */

  #keep(setCookies: readonly string[]): void {
    for (const line of setCookies) {
      const [pair = '', ...attributes] = line.split(';');
      const at = pair.indexOf('=');
      if (at < 1) continue;
      const name = pair.slice(0, at).trim();
      const value = pair.slice(at + 1).trim();
      const gone = value === '' || attributes.some((a) => /^\s*max-age\s*=\s*(0|-\d+)\s*$/i.test(a)) || attributes.some((a) => /^\s*expires\s*=/i.test(a) && Date.parse(a.slice(a.indexOf('=') + 1)) <= Date.now());
      if (gone) this.#cookies.delete(name);
      else this.#cookies.set(name, value);
    }
  }

  #cookieHeader(): Record<string, string> {
    return this.#cookies.size ? { cookie: [...this.#cookies].map(([name, value]) => `${name}=${value}`).join('; ') } : {};
  }

  /** The runtime's requests (manifest, state, events): what a same-origin script's fetch sends. */
  readonly #fetch: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set('origin', this.#host.origin);
    headers.set('sec-fetch-site', 'same-origin');
    headers.set('sec-fetch-mode', 'cors');
    headers.set('sec-fetch-dest', 'empty');
    for (const [name, value] of Object.entries(this.#cookieHeader())) headers.set(name, value);
    const response = await fetch(new URL(String(input), this.#host.origin), { ...init, headers });
    this.#keep(response.headers.getSetCookie());
    return response;
  };

  /** A navigation: GET the page, follow the host's redirects, parse it and let the runtime resume it. */
  async #load(start: string): Promise<void> {
    this.#shown?.runtime.dispose();
    this.#shown = null;
    let path = start;
    let html = '';
    for (let hop = 0; ; hop++) {
      const response = await fetch(new URL(path, this.#host.origin), {
        redirect: 'manual',
        headers: { accept: 'text/html', 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', ...this.#cookieHeader() },
      });
      this.#keep(response.headers.getSetCookie());
      const body = await response.text();
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        const next = new URL(location, new URL(path, this.#host.origin));
        if (next.origin !== this.#host.origin) throw new ScreenTestError(`GET ${path} redirects outside the app (${next.origin})`, response.status);
        if (hop >= REDIRECTS) throw new ScreenTestError(`GET ${start}: more than ${REDIRECTS} redirects`, response.status);
        path = next.pathname;
        continue;
      }
      if (response.status !== 200) throw new ScreenTestError(`GET ${path} answered ${response.status} ${body.slice(0, 200).trim()}`.trim(), response.status);
      html = body;
      break;
    }

    const viewId = path.split('/').pop() as string;
    const page = readPage(html);
    const element = page.contexts.find((e) => attribute(e, 'data-luxel-view') === viewId) ?? page.contexts[0];
    if (!element) throw new ScreenTestError(`GET ${path}: the page has no Luxel context`);
    // The context's declaration, read as the runtime's boot reads it.
    const data = (name: string) => attribute(element, `data-luxel-${name}`);
    const rendererName = data('renderer') ?? 'dom';
    const manifestUrl = data('manifest');
    const manifestIntegrity = data('manifest-integrity');
    const view = data('view');
    if (rendererName !== 'dom') throw new ScreenTestError(`GET ${path}: the page is rendered by "${rendererName}"; luxel test reads Luxel DOM pages`);
    if (!view || !manifestUrl || !manifestIntegrity) throw new ScreenTestError(`GET ${path}: the page's context declares no view or no manifest`);
    // --mutate-bindings: the zone is taken out of this view's compiled artifacts (the parsed page here,
    // the manifest and the state in the transport) before anything is mounted (mutate.ts).
    const [removedView, removedZone] = (process.env[REMOVE_VARIABLE] ?? '').split('/');
    const without = removedView === view && removedZone ? removedZone : undefined;
    if (without !== undefined) removeFromPage(element, without);
    // The sign-out forms of the served page, recognised by the check the host and `luxel check` use
    // (it throws on a form with an address that is not exactly the compiler's), and still in the page.
    let forms: string[];
    try {
      forms = logoutZones(html);
    } catch (error) {
      throw new ScreenTestError(`GET ${path}: ${(error as Error).message}`);
    }
    const inForm = new Set(
      descendants(element)
        .filter((e) => e.tagName === 'button' && (e.parentNode as PageElement | null)?.tagName === 'form' && attribute(e.parentNode as PageElement, 'action') === LOGOUT_PATH)
        .map((e) => attribute(e, 'data-zone')),
    );
    const signOut = new Set(forms.filter((zone) => zone !== '' && inForm.has(zone)));
    const route = data('route');
    const timeout = data('timeout-ms') ?? '';

    let model: PageModel | undefined;
    const runtime = createRuntime({
      transport: (gateway, options) => {
        const transport = createHttpTransport(gateway, { ...options, fetch: this.#fetch });
        return without === undefined ? transport : transportWithout(transport, without);
      },
      renderers: [
        modelRenderer((created) => {
          model = created;
        }),
      ],
      // A full-page navigation: recorded here, made by the page once the event has settled.
      navigate: (url) => {
        this.#navigation = url;
      },
    });
    const context = await runtime.mount({
      id: 'ctx0',
      host: modelHost(element, without) as ContextSpec['host'],
      viewId: view,
      manifestUrl,
      manifestIntegrity,
      gateway: data('gateway') ?? '/_luxel',
      renderer: 'render.dom',
      ...(route ? { route } : {}),
      ...(/^[1-9]\d{0,6}$/.test(timeout) ? { timeoutMs: Number(timeout) } : {}),
    });
    if (context.phase !== 'mounted' || !context.manifest || !model) {
      runtime.dispose();
      throw new ScreenTestError(`GET ${path}: the page of "${view}" did not resume (${context.failure ?? context.phase})`);
    }
    this.#shown = { viewId: view, path, title: page.title, runtime, context, manifest: context.manifest, model, signOut };
  }

  #current(): Shown {
    if (!this.#shown) throw new ScreenTestError('the page is closed, or its last navigation failed');
    return this.#shown;
  }

  /* ── the view: what the page shows ────────────────────────────────── */

  /** The zones of `kinds` the page shows: declared by the compiled view and present in the served HTML. */
  #zones(kinds: readonly ZoneKind[]): ZoneDecl[] {
    const { manifest, model, signOut } = this.#current();
    // A sign-out form's button is an action to a person; the manifest lists its zone as a fixed text.
    const action = kinds.includes('action');
    return manifest.zones.filter((z) => (signOut.has(z.zoneId) ? action : kinds.includes(z.kind)) && model.elements.has(z.zoneId));
  }

  /**
   * The text a zone's element shows: what the server wrote into the page, until the runtime paints
   * the zone; from then on what the runtime writes there (the context's effective text).
   */
  #shownText(zone: ZoneDecl): string {
    const { context, model } = this.#current();
    if (!model.painted.has(zone.zoneId)) return model.served.get(zone.zoneId) ?? '';
    const effective = context.zone(zone.zoneId);
    return zone.kind === 'money' ? (effective.state.text ?? '') : effective.label;
  }

  /**
   * The name a person knows a zone by, taken from the served page: an action's own text, a field's
   * `<label>` (or aria-label). A collection is named by its aria-label when the page has one;
   * Luxel DOM does not write a list's label into the page yet (GAPS.md), so the compiled view's label
   * stands in for it. An action or a field the page gives no name has none here either.
   */
  #label(zone: ZoneDecl): string {
    const { model, signOut } = this.#current();
    // A sign-out form's button: its served text (the runtime never paints it).
    if (signOut.has(zone.zoneId)) return model.served.get(zone.zoneId) ?? '';
    if (zone.kind === 'action') return this.#shownText(zone);
    if (zone.kind === 'input') return model.names.get(zone.zoneId) ?? '';
    return model.names.get(zone.zoneId) ?? zone.label ?? '';
  }

  #find(kinds: readonly ZoneKind[], selector: ZoneSelector): ZoneDecl {
    const what = WHAT[kinds[0] as ZoneKind] ?? 'zone';
    const zones = this.#zones(kinds);
    const { viewId } = this.#current();
    if (typeof selector !== 'string') {
      const zone = zones.find((z) => z.zoneId === selector.zone);
      if (!zone) throw new ScreenTestError(`screen "${viewId}" shows no ${what} with the id "${selector.zone}" (it has: ${zones.map((z) => z.zoneId).join(', ') || 'none'})`);
      return zone;
    }
    const matches = zones.filter((z) => this.#label(z) === selector);
    if (matches.length === 1) return matches[0] as ZoneDecl;
    if (matches.length > 1) throw new ScreenTestError(`screen "${viewId}" shows ${matches.length} ${what}s labelled "${selector}": name one by its id, { zone: '${matches[0]?.zoneId}' }`);
    throw new ScreenTestError(`screen "${viewId}" shows no ${what} labelled "${selector}" (it has: ${zones.map((z) => `"${this.#label(z)}"`).join(', ') || 'none'})`);
  }

  /** The id of the screen the page shows now (after a redirect or a navigation, the one arrived at). */
  get screen(): string {
    return this.#current().viewId;
  }

  /** The path of the page shown now. */
  get path(): string {
    return this.#current().path;
  }

  /** The document's title. */
  get title(): string {
    return this.#current().title;
  }

  /** The text a text zone shows, by the zone's id (a bound text's id is its state field's name). */
  text(id: string): string {
    return this.#shownText(this.#find(['text', 'money'], { zone: id }));
  }

  #statusZone(id?: string): ZoneDecl {
    if (id !== undefined) return this.#find(['status'], { zone: id });
    const zones = this.#zones(['status']);
    if (zones.length === 1) return zones[0] as ZoneDecl;
    throw new ScreenTestError(`screen "${this.#current().viewId}" shows ${zones.length === 0 ? 'no status zone' : `${zones.length} status zones (${zones.map((z) => z.zoneId).join(', ')}): name one by its id`}`);
  }

  /** The message a status zone shows ("" when it shows none). Without an id: the screen's only status zone. */
  status(id?: string): string {
    const { state } = this.#current().context.zone(this.#statusZone(id).zoneId);
    return (state.status === 'error' || state.status === 'success') && state.text ? state.text : '';
  }

  /** Whether the status zone shows an error, a success message or nothing. */
  statusKind(id?: string): 'error' | 'success' | 'none' {
    const { state } = this.#current().context.zone(this.#statusZone(id).zoneId);
    return (state.status === 'error' || state.status === 'success') && state.text ? state.status : 'none';
  }

  /** A field, by its label. */
  field(selector: ZoneSelector): FieldModel {
    const zone = this.#find(['input'], selector);
    const effective = this.#current().context.zone(zone.zoneId);
    return { label: this.#label(zone), value: effective.value, disabled: effective.disabled, type: zone.input?.inputType ?? 'text', maxLength: zone.input?.maxLength ?? 0, required: zone.input?.required === true };
  }

  /** An action of the page (not of a collection's items), by its label. */
  action(selector: ZoneSelector): ActionModel {
    const zone = this.#find(['action'], selector);
    if (this.#current().signOut.has(zone.zoneId)) return { label: this.#label(zone), disabled: false };
    return { label: this.#label(zone), disabled: this.#current().context.zone(zone.zoneId).disabled };
  }

  /** The items a collection shows, by the collection's label, in the page's order. */
  rows(selector: ZoneSelector): RowModel[] {
    const zone = this.#find(['collection'], selector);
    const { context, model } = this.#current();
    const row = zone.collection?.itemKind === 'row';
    return (context.zone(zone.zoneId).state.items ?? []).map((item) => ({
      key: item.key,
      cells: typeof item.text === 'string' ? [item.text] : [...(item.text ?? [])],
      disabled: item.disabled === true,
      // The buttons this item's own element has (a hole in the list: the row lacks that button).
      actions: row ? model.rowButtons(zone.zoneId, item.key).filter((label): label is string => label !== undefined) : [],
    }));
  }

  /* ── what a person does ───────────────────────────────────────────── */

  /** Types into fields, by label. Presentation state only, as in a browser: nothing is sent. */
  fill(values: Readonly<Record<string, string>>): void {
    const { context, viewId } = this.#current();
    for (const [label, value] of Object.entries(values)) {
      const zone = this.#find(['input'], label);
      if (typeof value !== 'string') throw new ScreenTestError(`fill: the value of "${label}" must be a string`);
      if (context.zone(zone.zoneId).disabled) throw new ScreenTestError(`screen "${viewId}": the field "${label}" is disabled`);
      // A browser stops typing at maxlength (counted in UTF-16 code units).
      const max = zone.input?.maxLength;
      if (max !== undefined && value.length > max) throw new ScreenTestError(`screen "${viewId}": the field "${label}" takes at most ${max} characters; a person cannot type ${value.length}`);
      context.input(zone.zoneId, value);
    }
  }

  /** The event an action of the compiled view sends, or a refusal the harness can explain. */
  #event(name: string): EventDecl {
    const { manifest, viewId } = this.#current();
    const event = manifest.events.find((e) => e.event === name);
    if (!event) throw new ScreenTestError(`screen "${viewId}": the action's event is not declared by the compiled view`);
    if (event.fields.some((f) => f.type === 'rows')) throw new ScreenTestError(`screen "${viewId}": the action sends the rows of a collection; luxel test does not fill row inputs yet (GAPS.md)`);
    return event;
  }

  /** Sends through the runtime core (its checks, its encoding, its one event in flight), then navigates if the answer says so. */
  async #send(zoneId: string, key?: string, act?: string): Promise<PressResult> {
    const { context, viewId } = this.#current();
    let outcome: string | undefined;
    const stop = context.on('event:settled', (detail) => {
      outcome = (detail as { outcome: string }).outcome;
    });
    try {
      await context.submit(zoneId, key, act);
    } finally {
      stop();
    }
    if (outcome === undefined) throw new ScreenTestError(`screen "${viewId}": the page did not send the event`);
    const target = this.#navigation;
    this.#navigation = null;
    if (target) await this.#load(target);
    return { outcome };
  }

  /**
   * Submits the page's sign-out form (`<Logout>`) as a browser does. It is not a Luxel event: the
   * runtime leaves that form to the browser, which posts it as a navigation. Sent: POST
   * /_luxel/logout with an empty urlencoded body, `Origin: null`, `Sec-Fetch-Site: same-origin`,
   * `Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: document` (what Chromium sends for that form) and
   * the page's cookies. The answer's cookies are kept (the session's is cleared), and its 303 is
   * followed as a navigation: the page becomes the destination.
   */
  async #signOut(): Promise<PressResult> {
    // Sent with node:http, not fetch: Node's fetch writes its own Sec-Fetch-Mode ("cors") over the
    // one given, and a form's navigation is not a fetch.
    const answer = await new Promise<{ status: number; location: string | undefined; cookies: string[]; body: string }>((resolve, reject) => {
      const sent = request(
        new URL(LOGOUT_PATH, this.#host.origin),
        {
          method: 'POST',
          headers: {
            accept: 'text/html',
            'content-type': 'application/x-www-form-urlencoded',
            'content-length': '0',
            origin: 'null',
            'sec-fetch-site': 'same-origin',
            'sec-fetch-mode': 'navigate',
            'sec-fetch-dest': 'document',
            ...this.#cookieHeader(),
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('error', reject);
          response.on('end', () => resolve({ status: response.statusCode ?? 0, location: response.headers.location, cookies: response.headers['set-cookie'] ?? [], body: Buffer.concat(chunks).toString('utf8') }));
        },
      );
      sent.on('error', reject);
      sent.end();
    });
    this.#keep(answer.cookies);
    const { location } = answer;
    if (answer.status !== 303 || !location) throw new ScreenTestError(`POST ${LOGOUT_PATH} (the sign-out form) answered ${answer.status} ${answer.body.slice(0, 200).trim()}`.trim(), answer.status);
    const next = new URL(location, this.#host.origin);
    if (next.origin !== this.#host.origin) throw new ScreenTestError(`POST ${LOGOUT_PATH} redirects outside the app (${next.origin})`, answer.status);
    await this.#load(next.pathname);
    return { outcome: 'applied' };
  }

  /** Presses an action of the page, by its label. Resolves when the answer has been applied (and the navigation made). */
  async press(selector: ZoneSelector): Promise<PressResult> {
    const zone = this.#find(['action'], selector);
    const { context, viewId, signOut } = this.#current();
    if (signOut.has(zone.zoneId)) return this.#signOut();
    // Named by its id, an action still has to show a text: a person presses what they can read.
    if (this.#label(zone) === '') throw new ScreenTestError(`screen "${viewId}": the action "${zone.zoneId}" shows no text in the served page; a person has nothing to press`);
    if (context.zone(zone.zoneId).disabled) throw new ScreenTestError(`screen "${viewId}": the action "${this.#label(zone)}" is disabled`);
    this.#event(zone.action?.event ?? '');
    return this.#send(zone.zoneId);
  }

  /**
   * Presses an action of one item of a collection. `row`: a text one of the item's cells shows, or
   * `{ key }`. `action`: the label of the row's button (optional when a row has one); for a list of
   * plain actions (a pager) the item is the button.
   */
  async pressIn(collection: ZoneSelector, row: string | { key: string }, action?: string): Promise<PressResult> {
    const zone = this.#find(['collection'], collection);
    const { viewId } = this.#current();
    const name = this.#label(zone) || zone.zoneId;
    const items = this.rows({ zone: zone.zoneId });
    const matches = items.filter((item) => (typeof row === 'string' ? item.cells.includes(row) : item.key === row.key));
    const shown = typeof row === 'string' ? `"${row}"` : `with the key "${row.key}"`;
    if (matches.length === 0) throw new ScreenTestError(`screen "${viewId}": "${name}" shows no item ${shown} (it shows: ${items.map((i) => `"${i.cells.join(' | ')}"`).join(', ') || 'nothing'})`);
    if (matches.length > 1) throw new ScreenTestError(`screen "${viewId}": "${name}" shows ${matches.length} items ${shown}: name one by its key, { key: '${matches[0]?.key}' }`);
    const item = matches[0] as RowModel;
    if (item.disabled) throw new ScreenTestError(`screen "${viewId}": the item ${shown} of "${name}" is disabled`);
    const decl = zone.collection;
    if (decl?.itemKind === 'action' && decl.action) {
      if (action !== undefined) throw new ScreenTestError(`screen "${viewId}": the items of "${name}" are the buttons themselves; pressIn takes no action label for them`);
      this.#event(decl.action.event);
      return this.#send(zone.zoneId, item.key);
    }
    if (decl?.itemKind !== 'row' || !decl.row) throw new ScreenTestError(`screen "${viewId}": the items of "${name}" have no action`);
    const labels = item.actions;
    // By the index the row's own button carries: a button the row does not have cannot be pressed.
    const buttons = this.#current().model.rowButtons(zone.zoneId, item.key);
    const index = action === undefined ? (labels.length === 1 ? buttons.findIndex((label) => label !== undefined) : -1) : buttons.indexOf(action);
    const target = index < 0 ? undefined : decl.row.actions[index];
    if (!target) {
      throw new ScreenTestError(
        action === undefined
          ? `screen "${viewId}": the row ${shown} of "${name}" has ${labels.length} actions (${labels.map((l) => `"${l}"`).join(', ') || 'none'}): name the one to press`
          : `screen "${viewId}": the row ${shown} of "${name}" has no action labelled "${action}" (it has: ${labels.map((l) => `"${l}"`).join(', ') || 'none'})`,
      );
    }
    this.#event(target.event);
    return this.#send(zone.zoneId, item.key, String(index));
  }

  /** Goes to a screen of the app in this page (the same cookies), as a person typing its address. */
  async goto(screen: ScreenRef): Promise<void> {
    const id = screenId(screen);
    if (!this.#host.config.views[id]) throw new ScreenTestError(`the app has no screen "${id}" (it has: ${Object.keys(this.#host.config.views).join(', ')})`);
    await this.#load(`/${this.#variant}/${id}`);
  }

  /** Loads the page shown again. */
  async reload(): Promise<void> {
    await this.#load(this.#current().path);
  }

  /** Unmounts the page's context (an event in flight is aborted). */
  close(): void {
    this.#shown?.runtime.dispose();
    this.#shown = null;
  }
}

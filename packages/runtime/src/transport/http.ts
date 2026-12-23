// HTTP transport (separate module). Request/response only, no persistent
// connection (decision 11). Every response is validated by @luxel-framework/protocol
// before the core sees it.
import {
  decodeEventAnswer,
  type DynamicState,
  encodeEventRequest,
  parseJson,
  type StaticManifest,
  checkDynamicState,
  type WireView,
} from '@luxel-framework/protocol';
import { type Answer, type Transport, TransportError } from '../core/types.js';

const GATEWAY = /^\/[A-Za-z0-9/_-]*$/;

/** A request (headers and body) that takes longer than this is a network error. */
export const DEFAULT_TIMEOUT_MS = 15_000;

export interface HttpTransportOptions {
  fetch?: typeof fetch;
  /** Per request, headers and body included. Default DEFAULT_TIMEOUT_MS. */
  timeoutMs?: number;
}

export function createHttpTransport(gateway: string, options: HttpTransportOptions = {}): Transport {
  if (!GATEWAY.test(gateway)) throw new Error('gateway');
  const base = gateway.replace(/\/$/, '');
  const fetchImpl = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('timeoutMs');

  /**
   * The caller's signal (the context unmounting) or the timeout, whichever comes first.
   * A timeout is a network error: same message, same eventId on retry (VSA-0001 §9).
   * The one signal given to fetch is read again in the catch, so this function holds it until the request ends:
   * WebKit collects a signal made by AbortSignal.any() that nothing holds, and the abort is then lost
   * (tests/e2e/reads-cancel.spec.mjs). Do not go back to a signal used only in the fetch call.
   */
  const request = async <T>(url: string, init: RequestInit, read: (response: Response) => Promise<T>): Promise<T> => {
    let signal = AbortSignal.timeout(timeoutMs);
    if (init.signal) signal = AbortSignal.any([init.signal, signal]);
    try {
      const response = await fetchImpl(url, { credentials: 'same-origin', ...init, signal });
      return await read(response);
    } catch (error) {
      if (init.signal?.aborted) throw error;
      if (error instanceof TransportError) throw error;
      throw new TransportError('network', signal.aborted ? 'timeout' : 'network error');
    }
  };

  // Sprint 7: parsed with the protocol's parser (no prototype keys at any depth, objects without
  // a prototype), never with response.json().
  const json = async (response: Response): Promise<unknown> => {
    const parsed = parseJson(await response.text());
    if (!parsed.ok) throw new TransportError('protocol', 'not JSON', response.status);
    return parsed.value;
  };

  return {
    // Sprint 6 (ADR-016): the manifest is fetched with its Subresource Integrity, written by the
    // host into the page from the bytes it validated at start-up. The browser refuses any other
    // bytes, so the runtime does not carry the manifest grammar: it checks only the version and,
    // in the context, the view. State and event answers (user data) are always validated.
    async fetchManifest(url, integrity, signal) {
      if (!/^sha256-[A-Za-z0-9+/]{43}=$/.test(integrity)) throw new TransportError('protocol', 'integrity');
      // Sprint 7: no protocol-version re-check here. The bytes are the ones the host negotiated at
      // start-up against these very modules (ADR-016), and SRI refuses any other bytes.
      return (await request(url, { signal, integrity }, async (response) => {
        if (!response.ok) throw new TransportError('http', `HTTP ${response.status}`, response.status);
        return json(response);
      })) as StaticManifest;
    },

    // Default cache mode (ADR-008): the response is `Cache-Control: no-store`, so nothing is
    // stored, and a `<link rel=preload>` of the state from the boot page can be consumed.
    async fetchState(viewId, signal) {
      const { body, csrfToken } = await request(`${base}/view/${encodeURIComponent(viewId)}`, { signal }, async (response) => {
        if (!response.ok) throw new TransportError('http', `HTTP ${response.status}`, response.status);
        return { body: await json(response), csrfToken: response.headers.get('x-luxel-csrf') };
      });
      const checked = checkDynamicState(body);
      // Both checks stay: a state that fails the grammar, or one of another view, is refused.
      if (!checked.ok || checked.value.viewId !== viewId) throw new TransportError('protocol', 'state');
      return { state: checked.value as DynamicState, csrfToken };
    },

    // VSA 0.6: the compact request (event and field indices from the manifest); the answer is
    // decoded against the same manifest (addresses, message templates) and validated.
    // 0.8 (Sprint 9, ADR-042): the page's context (view token, CSRF) in headers, which HTTP/2
    // compresses after the first request; the body carries only what changes. 0.8.1 (Sprint 10): the
    // view token's header is `Avt` (was X-Luxel-View: 9 bytes less on every HTTP/1.1 request), written
    // in lower case (names are case-insensitive; HTTP/2 sends them so; 4 B less in the core).
    sendEvent(manifest, event, csrfToken, signal) {
      // An absent table is `undefined` either way (the decoder tests each one before reading it).
      const view = { viewId: manifest.viewId, zones: new Set(manifest.zones.map((z) => z.zoneId)), addresses: manifest.addresses, texts: manifest.texts } as WireView;
      return request(
        `${base}/event`,
        {
          method: 'POST',
          signal,
          // No CSRF token yet (never after mount): an empty header, refused by the gateway like none.
          headers: { 'content-type': 'application/json', avt: event.viewToken, 'x-csrf-token': csrfToken ?? '' },
          body: encodeEventRequest(manifest, event),
        },
        // A body cut off mid-way (or by the timeout) is a network error too.
        async (response) => {
          const { status } = response;
          const decode = (text: string): Answer => {
            const parsed = parseJson(text);
            const answer = parsed.ok ? decodeEventAnswer(view, parsed.value, event.eventId) : parsed;
            // The modules and the gateway come from one deployment: an answer this runtime cannot read
            // is a protocol error (the gateway answers older runtimes in their own format, ADR-016).
            if (!answer.ok) throw new TransportError('protocol', `answer (HTTP ${status})`, status);
            return answer.value.kind === 'success' ? answer.value.response : answer.value.error;
          };
          // ADR-072 (VSA 0.9.1): the answer arrives in parts, one answer per line; the header says how
          // many lines follow the first. Each goes through the same parser and the same validation. The
          // module reads the lines; a body that ends before its last line, fails, or passes the one timeout
          // of the whole response is a network error, as for any answer (the module throws `TransportError`).
          const parts = response.headers.get('x-luxel-parts');
          return parts ? (await import('luxel:late')).lines(response, parts, TransportError, decode) : decode(await response.text());
        },
      );
    },
  };
}

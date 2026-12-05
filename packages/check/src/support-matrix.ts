// Sprint 13.5, ninth owner set (S1 in stages): the support matrix of `identity.mode: "gateway-jwt"`, in ONE place for
// `luxel build` and luxel-host (docs/guide/support-matrix.md).
//
// Stage S1-A supports gateway-jwt with complete (non-streamed) responses and the bundled session stores (memory,
// PostgreSQL). Every other combination is REFUSED before anything is served, with a stable code that names the
// combination and the stage that will bring it. Nothing is degraded in its place: a streamed view is not quietly
// buffered, a delegated store is not quietly wrapped, and a store is judged by the factory that made it, not by the
// name it gives itself. The codes never change meaning; a later stage that supports a
// combination stops raising its code.

/** The stable codes of the refusals. */
export const SUPPORT_MATRIX_CODES = Object.freeze({
  /** gateway-jwt with streamed pages (`stream: true`, app-wide or per view, or LUXEL_STREAM=1): stage S1-B. */
  streamedPages: 'LUXEL-M001',
  /** gateway-jwt with a session store that is not one of the bundled ones (delegated, third-party): stage S1-C. */
  sessionBackend: 'LUXEL-M002',
} as const);
export type SupportMatrixCode = (typeof SUPPORT_MATRIX_CODES)[keyof typeof SUPPORT_MATRIX_CODES];

/**
 * The session stores Luxel ships and supports under gateway-jwt in stage S1-A, by the factory that makes them:
 * "memory" (`createMemorySessionStore`, @luxel-framework/gateway) and "postgres" (`createPgSessionStore`,
 * @luxel-framework/postgres). A store is admitted by its provenance (the factory made it), never by the
 * `SessionStore.kind` it declares: any adapter can say "memory".
 */
export const BUNDLED_SESSION_STORE_KINDS: readonly string[] = Object.freeze(['memory', 'postgres']);

/** A refusal of the matrix: its code and a message that names the combination and the stage that brings it. */
export interface SupportMatrixRefusal {
  code: SupportMatrixCode;
  message: string;
}

const DOC = 'docs/guide/support-matrix.md';

/** What of a configuration asks for streamed pages (luxel.config or the built luxel.config.json). */
export interface StreamSettings {
  /** The app-wide default (luxel-host's `stream`). */
  stream?: unknown;
  /** Each view's own `stream`. */
  views?: Readonly<Record<string, { stream?: unknown } | undefined>> | undefined;
  /** Each composite page's own `stream` (luxel.config `pages`; the built luxel.config.json has none). */
  pages?: Readonly<Record<string, { stream?: unknown } | undefined>> | undefined;
}

/**
 * M001: gateway-jwt with streamed pages. `identity`: the configuration's `identity` (anything but undefined turns
 * gateway identity on; its fields are checked elsewhere). `env`: luxel-host's environment (LUXEL_STREAM=1 streams
 * every view); `luxel build` passes none. Streaming is refused as soon as the configuration ASKS for it (`true`
 * anywhere), whatever LUXEL_STREAM says: the configuration is what ships. Null when the combination is supported.
 */
export function identityStreamRefusal(identity: unknown, settings: StreamSettings, env?: { LUXEL_STREAM?: string | undefined }): SupportMatrixRefusal | null {
  if (identity === undefined) return null;
  const where: string[] = [];
  if (settings.stream === true) where.push('"stream": true for the app');
  for (const [id, view] of Object.entries(settings.views ?? {})) if (view?.stream === true) where.push(`"stream": true on view "${id.slice(0, 64)}"`);
  for (const [id, page] of Object.entries(settings.pages ?? {})) if (page?.stream === true) where.push(`"stream": true on page "${id.slice(0, 64)}"`);
  if (env?.LUXEL_STREAM === '1') where.push('LUXEL_STREAM=1');
  if (!where.length) return null;
  const shown = where.length > 3 ? `${where.slice(0, 3).join(', ')} and ${where.length - 3} more` : where.join(', ');
  return {
    code: SUPPORT_MATRIX_CODES.streamedPages,
    message: `${SUPPORT_MATRIX_CODES.streamedPages}: identity.mode "gateway-jwt" with streamed pages (${shown}) is not supported in stage S1-A; streaming under gateway identity comes with stage S1-B. Remove "stream" (and LUXEL_STREAM) to serve complete responses (${DOC})`,
  };
}

/**
 * M002: gateway-jwt with a session store that is not a bundled one. `kind`: the store's `SessionStore.kind`, only
 * compared with the framework's own words ("memory", "postgres", "delegated") to choose one of the fixed texts of the
 * code; it is never printed (cover fix NB3: an adapter's kind is adapter text, and its grammar admitted a session id).
 * `madeBy`: which bundled factory made the store, as luxel-host established it from the store object itself
 * ("memory", "postgres"), or null when no bundled factory made it. Null (supported) only for a store a bundled factory
 * made: a store that merely says "memory" or "postgres" is refused.
 */
export function identitySessionStoreRefusal(kind: unknown, madeBy: string | null): SupportMatrixRefusal | null {
  if (madeBy !== null && BUNDLED_SESSION_STORE_KINDS.includes(madeBy)) return null;
  const named =
    kind === 'memory'
      ? 'a session store that says "memory" but was not made by createMemorySessionStore'
      : kind === 'postgres'
        ? 'a session store that says "postgres" but was not made by createPgSessionStore'
        : kind === 'delegated'
          ? 'the "delegated" session store'
          : 'a session store with no recognized kind';
  const what = kind === 'delegated' ? 'a delegated session backend' : 'a third-party session backend';
  return {
    code: SUPPORT_MATRIX_CODES.sessionBackend,
    message: `${SUPPORT_MATRIX_CODES.sessionBackend}: identity.mode "gateway-jwt" with ${what} (${named}) is not supported in stage S1-A; delegated and third-party session backends come with stage S1-C. Use createMemorySessionStore (one node) or createPgSessionStore from @luxel-framework/postgres, unwrapped or wrapped with watchSessionStore (${DOC})`,
  };
}

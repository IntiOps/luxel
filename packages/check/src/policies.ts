// Policies an app declares in luxel.config.ts (`policies`), copied by `luxel build` into the host
// config. Each policy is either verifiable statically (luxel check proves it from the build) or
// needs a measurement or a load test (luxel check says NOT VERIFIABLE STATICALLY and, where it
// can, gives a static bound).

export interface Policies {
  /** Executable JavaScript a page of each view downloads, Brotli, KiB. Static. */
  jsBudgetKiB?: number;
  /** Bytes of a cold first load, KiB. Depends on the data: needs measurement (static lower bound reported). */
  initialTransferKiB?: number;
  /** App-specific executable bytes in the browser. Static; only 0 exists. */
  asef?: 0;
  /** Every collection declares maxItems, at most this many. Static. */
  maxCollectionItems?: number;
  /** Sprint 7: rows a row collection with inputs (a form's lines) may hold. Static. */
  maxRows?: number;
  /** Sprint 7: options a select may list (an options() path). Static. */
  maxOptions?: number;
  /**
   * Sprint 7: items a table (a row collection without inputs) shows per page; the rest is paginated on the
   * server. Static. Sprint 12.3 (C14): a collection declared `page: false, maxItems: n` in the contract (a
   * short, fixed list) is exempt; `maxItems` and `maxCollectionItems` still bound it.
   */
  pageSize?: number;
  /** The largest event request a view or surface can produce, bytes. Static. */
  maxPayloadBytes?: number;
  /** Size of a dynamic surface (untrusted JSON from an agent), bytes. Static (per surface). */
  maxSurfaceBytes?: number;
  /** Events views and surfaces may send: "contract" (default: any the contract declares) or a list. Static. */
  allowedEvents?: 'contract' | readonly string[];
  /** Components a view or a dynamic surface may use. Static. */
  allowedComponents?: readonly string[];
  /** Exposure: what must never appear in a public output or a surface. Static. */
  exposure?: {
    /** Extra secret patterns (regular expression sources), besides the built-in ones. */
    secrets?: readonly string[];
    /** Internal host names or patterns ("*.internal", "db.lab.local", "10.0.*"). */
    internalHosts?: readonly string[];
    /** Environment variables whose values are secret (their values are looked for). */
    secretEnv?: readonly string[];
    /** Server-only names (tables, internal identifiers) that must stay on the server. */
    serverOnly?: readonly string[];
  };
  /** The most sensitive data class a public (anonymous) view may show. Static. Default "internal". */
  publicMaxDataClass?: 'public' | 'internal' | 'confidential' | 'restricted';
  /** Throughput and latency under load: never verifiable statically. */
  scalability?: { rps?: number; p95Ms?: number };
}

export type Verifiability = 'static' | 'measurement';

/** Which policies luxel check can prove from the build alone. */
export const POLICY_KINDS: Record<keyof Policies, Verifiability> = {
  jsBudgetKiB: 'static',
  initialTransferKiB: 'measurement',
  asef: 'static',
  maxCollectionItems: 'static',
  maxRows: 'static',
  maxOptions: 'static',
  pageSize: 'static',
  maxPayloadBytes: 'static',
  maxSurfaceBytes: 'static',
  allowedEvents: 'static',
  allowedComponents: 'static',
  exposure: 'static',
  publicMaxDataClass: 'static',
  scalability: 'measurement',
};

export const DEFAULT_POLICIES: Required<Pick<Policies, 'asef' | 'maxSurfaceBytes' | 'allowedEvents' | 'publicMaxDataClass'>> = {
  asef: 0,
  maxSurfaceBytes: 16 * 1024,
  allowedEvents: 'contract',
  publicMaxDataClass: 'internal',
};

/** One policy's verdict in a check report. */
export interface PolicyResult {
  policy: keyof Policies;
  verifiability: Verifiability;
  verdict: 'pass' | 'fail' | 'NOT VERIFIABLE STATICALLY';
  detail: string;
}

export const DATA_CLASS_RANK = { public: 0, internal: 1, confidential: 2, restricted: 3 } as const;

/** Zone kind → the component a compiled view or a surface uses for it. */
export const COMPONENT_OF_KIND: Record<string, string> = { text: 'Text', money: 'Text', input: 'Field', action: 'Action', status: 'Status', collection: 'Collection', link: 'Link', number: 'Chart' };

/**
 * Sprint 12.3 (C15): the one definition of "a visitor without a session can open this route". The
 * host's route guard redirects every other route to its loginView; the build and the host's start
 * use the same predicate for the destination of a `<Logout>` (LUXEL-E066). A page (several contexts)
 * and a view that luxel.config does not list have no `public`, so they are not open.
 */
export const opensWithoutSession = (route: { public?: boolean } | undefined): boolean => route?.public === true;

// Client side of Scenarios B (/dashboard) and C (/transactions) for the React baselines (01's
// routes, 02's islands), against the shared JSON API (shared/server/api.mjs). Every value shown
// comes from the server: the client only keeps the last answer and the form's current values.
//
//   B: GET /api/ledger/dashboard every DASHBOARD_POLL_MS with fetch's default cache mode. The
//      answer carries ETag + `private, no-cache`, so the browser's HTTP cache revalidates it with
//      If-None-Match by itself; an unchanged dashboard is a 304 the browser turns into the cached
//      body, and the view keeps its state when the version did not change.
//   C: GET /api/ledger/transactions?q=&category=&sort=&page= (no-store) for Aplicar (page 1) and for
//      Anterior / Siguiente (the page shown ± 1, with the form's CURRENT values, SPEC.md).
import { useCallback, useEffect, useRef, useState } from 'react';
import { DASHBOARD_POLL_MS, DEFAULT_SORT, type MovementStatus, type SortKey } from '../../ledger/catalog.mjs';

export interface Movement {
  id: string;
  bookedOn: string;
  description: string;
  counterparty: string;
  category: string;
  amountCents: number;
  status: MovementStatus;
}

export interface LedgerDashboard {
  version: number;
  kpis: { version: number; incomeCents: number; spendCents: number; netCents: number; count: number };
  recent: { version: number; rows: Movement[] };
  chart: { version: number; maxCents: number; sections: { category: string; cents: number }[] };
}

export interface TransactionsPage {
  version: number;
  total: number;
  page: number;
  pages: number;
  rows: Movement[];
}

export interface LedgerFilters {
  q: string;
  category: string;
  sort: SortKey;
}

export const DEFAULT_FILTERS: LedgerFilters = { q: '', category: '', sort: DEFAULT_SORT };

/** A 401 means the session ended: by default, a full navigation to /login. */
const toLogin = (): void => window.location.assign('/login');

async function getLedger<T>(url: string, onUnauthorized: () => void): Promise<T | null> {
  let response: Response;
  try {
    response = await fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
  } catch {
    return null; // network error: keep what is shown, the next poll or click retries
  }
  if (response.status === 401) {
    onUnauthorized();
    return null;
  }
  return response.ok ? ((await response.json()) as T) : null;
}

/** Scenario B: the dashboard, polled. `initial` is the server-rendered one (02), or null (01). */
export function useLedgerDashboard(initial: LedgerDashboard | null, onUnauthorized: () => void = toLogin): LedgerDashboard | null {
  const [dashboard, setDashboard] = useState<LedgerDashboard | null>(initial);
  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;
  const loadedInitially = useRef(initial !== null);

  useEffect(() => {
    let active = true;
    const poll = async (): Promise<void> => {
      const next = await getLedger<LedgerDashboard>('/api/ledger/dashboard', () => unauthorized.current());
      if (active && next) setDashboard((shown) => (shown && shown.version === next.version ? shown : next));
    };
    if (!loadedInitially.current) void poll();
    const timer = window.setInterval(() => void poll(), DASHBOARD_POLL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);
  return dashboard;
}

export interface LedgerTransactions {
  filters: LedgerFilters;
  setFilters: (change: Partial<LedgerFilters>) => void;
  page: TransactionsPage | null;
  /** Aplicar: page 1 with the form's values. */
  apply: () => void;
  /** Anterior / Siguiente: the page shown ± 1 with the form's current values. */
  go: (which: 'previous' | 'next') => void;
}

/** Scenario C: the form's state and the page shown. `initialPage` is server-rendered (02), or null (01). */
export function useLedgerTransactions(
  initialFilters: LedgerFilters,
  initialPage: TransactionsPage | null,
  onUnauthorized: () => void = toLogin,
): LedgerTransactions {
  const [filters, setFiltersState] = useState<LedgerFilters>(initialFilters);
  const [page, setPage] = useState<TransactionsPage | null>(initialPage);
  const latest = useRef(0);
  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;

  const load = useCallback(async (query: LedgerFilters, pageNumber: number) => {
    const ticket = ++latest.current;
    const params = new URLSearchParams({ q: query.q, category: query.category, sort: query.sort, page: String(pageNumber) });
    const next = await getLedger<TransactionsPage>(`/api/ledger/transactions?${params}`, () => unauthorized.current());
    if (ticket !== latest.current) return; // a newer request was sent: its answer wins
    if (next) setPage(next);
  }, []);

  useEffect(() => {
    if (initialPage === null) void load(initialFilters, 1);
  }, []); // once, on mount

  const setFilters = useCallback((change: Partial<LedgerFilters>) => setFiltersState((current) => ({ ...current, ...change })), []);
  const apply = useCallback(() => void load(filters, 1), [load, filters]);
  const go = useCallback(
    (which: 'previous' | 'next') => {
      if (page) void load(filters, which === 'next' ? page.page + 1 : page.page - 1);
    },
    [load, filters, page],
  );
  return { filters, setFilters, page, apply, go };
}

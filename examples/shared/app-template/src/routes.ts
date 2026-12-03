export type RouteId = 'dashboard' | 'transactions' | 'transfer';

/** URL paths, shared by the SPA router and the Astro pages (one page per path). */
// Sprint 8: /transactions-v1 was /transactions, which is now Scenario C (shared/ledger/SPEC.md).
export const PATHS = {
  login: '/login',
  dashboard: '/',
  transactions: '/transactions-v1',
  transfer: '/transfer',
} as const;

export type AppPath = (typeof PATHS)[keyof typeof PATHS];

export interface NavItem {
  id: RouteId;
  label: string;
  href: AppPath;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { id: 'dashboard', label: 'Resumen', href: PATHS.dashboard },
  { id: 'transactions', label: 'Movimientos', href: PATHS.transactions },
  { id: 'transfer', label: 'Transferir', href: PATHS.transfer },
];

export const PAGE_TITLES: Record<RouteId, string> = {
  dashboard: 'Resumen financiero',
  transactions: 'Movimientos',
  transfer: 'Transferir',
};

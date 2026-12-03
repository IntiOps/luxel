import { CATEGORIES } from '../catalog';
import type { CategoryId } from '../types';

export type SortKey = 'date-desc' | 'date-asc' | 'amount-desc' | 'amount-asc';
export type CategoryFilter = CategoryId | 'all';

export const SORTS: Record<SortKey, string> = {
  'date-desc': 'Más recientes',
  'date-asc': 'Más antiguos',
  'amount-desc': 'Mayor monto',
  'amount-asc': 'Menor monto',
};

export const isSortKey = (value: string): value is SortKey => value in SORTS;
export const isCategoryFilter = (value: string): value is CategoryFilter =>
  value === 'all' || CATEGORIES.some((c) => c.id === value);

export interface RowFacts {
  dateMs: number;
  amountCents: number;
  category: CategoryId;
  /** Lower-cased merchant + reference, what the search box matches. */
  search: string;
}

export function matches(row: RowFacts, needle: string, category: CategoryFilter): boolean {
  return (category === 'all' || row.category === category) && (needle === '' || row.search.includes(needle));
}

export function compareRows(sort: SortKey): (a: RowFacts, b: RowFacts) => number {
  const sign = sort.endsWith('asc') ? 1 : -1;
  return sort.startsWith('date')
    ? (a, b) => sign * (a.dateMs - b.dateMs)
    : (a, b) => sign * (Math.abs(a.amountCents) - Math.abs(b.amountCents));
}

export function sumTotals(rows: readonly { amountCents: number }[]): { in: number; out: number } {
  const totals = { in: 0, out: 0 };
  for (const row of rows) {
    if (row.amountCents >= 0) totals.in += row.amountCents;
    else totals.out -= row.amountCents;
  }
  return totals;
}

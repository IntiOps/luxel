// Heavy view #2: every row of the year (2,000) in one table, with search,
// category filter and sorting done on the client. No virtualization on purpose:
// it is the typical SPA data grid, and in Astro (/transactions) it is an island
// that hydrates the full table — the documented worst case for islands.
import { useDeferredValue, useMemo, useState } from 'react';
import type { Transaction } from '../types';
import { useBenchmarkReport } from '../useBenchmarkReport';
import TransactionsFiltersBar from './TransactionsFiltersBar';
import TransactionsTable from './TransactionsTable';
import { compareRows, matches, sumTotals, type CategoryFilter, type SortKey } from './transactionsShared';

export interface TransactionsViewProps {
  transactions: readonly Transaction[];
  /** SPA only: label for the benchmark report. */
  variant?: string;
}

export default function TransactionsView({ transactions, variant }: TransactionsViewProps) {
  useBenchmarkReport(variant);
  const [query, setQuery] = useState<string>('');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [sort, setSort] = useState<SortKey>('date-desc');
  const deferredQuery = useDeferredValue(query);

  // Search text computed once per data set, not on every keystroke.
  const indexed = useMemo(
    () => transactions.map((tx) => ({ ...tx, search: `${tx.merchant} ${tx.id}`.toLowerCase() })),
    [transactions],
  );

  const rows = useMemo(() => {
    const needle = deferredQuery.trim().toLowerCase();
    return indexed.filter((tx) => matches(tx, needle, category)).sort(compareRows(sort));
  }, [indexed, deferredQuery, category, sort]);

  const totals = useMemo(() => sumTotals(rows), [rows]);

  return (
    <section className="card panel" data-testid="transactions">
      <TransactionsFiltersBar
        query={query}
        onQuery={setQuery}
        category={category}
        onCategory={setCategory}
        sort={sort}
        onSort={setSort}
        count={rows.length}
        totalInCents={totals.in}
        totalOutCents={totals.out}
      />
      <TransactionsTable rows={rows} />
    </section>
  );
}

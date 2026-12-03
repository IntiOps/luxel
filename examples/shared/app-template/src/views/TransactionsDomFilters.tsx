// Astro /transactions-static: the only island on the page. The 2,000-row table
// is server-rendered HTML that React never owns; this component renders just
// the controls and filters/sorts the existing rows in place (hidden + reorder),
// so hydration touches a handful of nodes instead of the whole table.
import { useDeferredValue, useEffect, useRef, useState } from 'react';
import type { CategoryId } from '../types';
import TransactionsFiltersBar from './TransactionsFiltersBar';
import { compareRows, matches, type CategoryFilter, type RowFacts, type SortKey } from './transactionsShared';

export interface TransactionsDomFiltersProps {
  initialCount: number;
  initialInCents: number;
  initialOutCents: number;
}

interface Row extends RowFacts {
  element: HTMLTableRowElement;
}

function readRows(body: HTMLTableSectionElement): Row[] {
  return Array.from(body.rows, (element) => ({
    element,
    dateMs: Number(element.dataset.date),
    amountCents: Number(element.dataset.amount),
    category: element.dataset.category as CategoryId,
    search: element.dataset.search ?? '',
  }));
}

export default function TransactionsDomFilters({ initialCount, initialInCents, initialOutCents }: TransactionsDomFiltersProps) {
  const [query, setQuery] = useState<string>('');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [sort, setSort] = useState<SortKey>('date-desc');
  const [summary, setSummary] = useState({ count: initialCount, in: initialInCents, out: initialOutCents });
  const deferredQuery = useDeferredValue(query);
  const rowsRef = useRef<Row[] | null>(null);
  const untouched = deferredQuery === '' && category === 'all' && sort === 'date-desc';

  useEffect(() => {
    // The server already rendered the default view: nothing to do at hydration.
    if (untouched && rowsRef.current === null) return;
    const body = document.querySelector<HTMLTableSectionElement>('[data-transactions-body]');
    if (!body) return;
    rowsRef.current ??= readRows(body);

    const needle = deferredQuery.trim().toLowerCase();
    const visible: Row[] = [];
    const totals = { in: 0, out: 0 };
    for (const row of rowsRef.current) {
      const show = matches(row, needle, category);
      row.element.hidden = !show;
      if (!show) continue;
      visible.push(row);
      if (row.amountCents >= 0) totals.in += row.amountCents;
      else totals.out -= row.amountCents;
    }
    visible.sort(compareRows(sort));
    body.append(...visible.map((row) => row.element));
    setSummary({ count: visible.length, ...totals });
  }, [deferredQuery, category, sort, untouched]);

  return (
    <TransactionsFiltersBar
      query={query}
      onQuery={setQuery}
      category={category}
      onCategory={setCategory}
      sort={sort}
      onSort={setSort}
      count={summary.count}
      totalInCents={summary.in}
      totalOutCents={summary.out}
    />
  );
}

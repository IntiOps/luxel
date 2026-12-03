// Scenario C, the movements (/transactions, examples/shared/ledger/SPEC.md). The same DOM as
// examples/shared/ledger/render.mjs (05-htmx, 04-vanilla). Search, filter, sort, count and page
// are the server's (GET /api/ledger/transactions); this keeps the form's current values and the
// page shown. 01 renders LedgerTransactionsPage and fetches the first page; 02 renders the <main>
// and the title on the server and LedgerTransactionsLive as an island with the first page.
import { useEffect } from 'react';
import { CATEGORIES, SORT_LABELS, type SortKey, summaryText, TEXT } from '../../../ledger/catalog.mjs';
import { type LedgerFilters, type TransactionsPage, useLedgerTransactions } from '../ledgerClient';
import { markInteractive } from '../metrics';
import MovementsTable from './MovementsTable';

const SORT_ENTRIES = Object.entries(SORT_LABELS) as [SortKey, string][];

export interface LedgerTransactionsLiveProps {
  initialFilters: LedgerFilters;
  /** The server's first page (02), or null to fetch it (01). */
  initialPage: TransactionsPage | null;
  /** SPA only: label for the benchmark report, sent once the data has rendered. */
  variant?: string;
  onUnauthorized?: () => void;
}

export function LedgerTransactionsLive({ initialFilters, initialPage, variant, onUnauthorized }: LedgerTransactionsLiveProps) {
  const { filters, setFilters, page, apply, go } = useLedgerTransactions(initialFilters, initialPage, onUnauthorized);
  const ready = page !== null;
  useEffect(() => {
    if (ready && variant) markInteractive(variant, performance.now());
  }, [ready, variant]);

  return (
    <section className="card panel ledger-panel">
      <form
        className="ledger-filters"
        id="ledger-filters"
        method="get"
        action="/transactions"
        onSubmit={(event) => {
          event.preventDefault();
          apply();
        }}
      >
        <div className="filters__field">
          <label htmlFor="ledger-q">{TEXT.search}</label>
          <input
            id="ledger-q"
            name="q"
            type="text"
            maxLength={40}
            autoComplete="off"
            placeholder={TEXT.searchPlaceholder}
            value={filters.q}
            onChange={(event) => setFilters({ q: event.target.value })}
          />
        </div>
        <div className="filters__field">
          <label htmlFor="ledger-category">{TEXT.category}</label>
          <select id="ledger-category" name="category" value={filters.category} onChange={(event) => setFilters({ category: event.target.value })}>
            <option value="">{TEXT.allCategories}</option>
            {CATEGORIES.map((category) => (
              <option key={category} value={category}>
                {category}
              </option>
            ))}
          </select>
        </div>
        <div className="filters__field">
          <label htmlFor="ledger-sort">{TEXT.sort}</label>
          <select id="ledger-sort" name="sort" value={filters.sort} onChange={(event) => setFilters({ sort: event.target.value as SortKey })}>
            {SORT_ENTRIES.map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <button className="button" type="submit">
          {TEXT.apply}
        </button>
      </form>
      <div className="ledger-results" id="ledger-results">
        {page ? (
          <>
            <p className="ledger__summary" data-testid="summary">
              {summaryText(page)}
            </p>
            <MovementsTable rows={page.rows} bodyTestId="rows" />
            <nav className="ledger-pager">
              <button className="button button--ghost" type="button" data-pager="previous" disabled={page.page <= 1} onClick={() => go('previous')}>
                {TEXT.previous}
              </button>
              <button className="button button--ghost" type="button" data-pager="next" disabled={page.page >= page.pages} onClick={() => go('next')}>
                {TEXT.next}
              </button>
            </nav>
          </>
        ) : (
          <p className="panel__meta">{TEXT.loading}</p>
        )}
      </div>
    </section>
  );
}

/** The whole page (01). */
export default function LedgerTransactionsPage(props: LedgerTransactionsLiveProps) {
  return (
    <main className="ledger" data-testid="ledger-transactions">
      <h1>{TEXT.transactionsTitle}</h1>
      <LedgerTransactionsLive {...props} />
    </main>
  );
}

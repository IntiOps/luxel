import { CATEGORIES } from '../catalog';
import { formatCents } from '../format';
import { isCategoryFilter, isSortKey, SORTS, type CategoryFilter, type SortKey } from './transactionsShared';

export interface TransactionsFiltersBarProps {
  query: string;
  onQuery: (value: string) => void;
  category: CategoryFilter;
  onCategory: (value: CategoryFilter) => void;
  sort: SortKey;
  onSort: (value: SortKey) => void;
  count: number;
  totalInCents: number;
  totalOutCents: number;
}

/** Search, category and sort controls plus the summary line. Presentational only. */
export default function TransactionsFiltersBar(props: TransactionsFiltersBarProps) {
  return (
    <div className="filters">
      <label className="filters__field">
        <span>Buscar</span>
        <input
          type="search"
          placeholder="Comercio o referencia"
          value={props.query}
          onChange={(event) => props.onQuery(event.target.value)}
        />
      </label>
      <label className="filters__field">
        <span>Categoría</span>
        <select
          value={props.category}
          onChange={(event) => {
            if (isCategoryFilter(event.target.value)) props.onCategory(event.target.value);
          }}
        >
          <option value="all">Todas</option>
          {CATEGORIES.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      <label className="filters__field">
        <span>Orden</span>
        <select
          value={props.sort}
          onChange={(event) => {
            if (isSortKey(event.target.value)) props.onSort(event.target.value);
          }}
        >
          {Object.entries(SORTS).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <p className="filters__summary" aria-live="polite" data-testid="transactions-count">
        {props.count.toLocaleString('en-US')} movimientos · entradas{' '}
        <span className="amount--in">{formatCents(props.totalInCents)}</span> · salidas{' '}
        <span className="amount--out">{formatCents(-props.totalOutCents)}</span>
      </p>
    </div>
  );
}

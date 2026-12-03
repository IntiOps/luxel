import { ACCOUNT_LABELS, categoryLabel } from '../catalog';
import { formatCents, formatDate } from '../format';
import type { Transaction } from '../types';

export interface TransactionsTableProps {
  rows: readonly Transaction[];
  /**
   * Emit data-* attributes on each row, so TransactionsDomFilters can filter
   * and sort the server-rendered table without React owning it.
   */
  withRowFacts?: boolean;
}

/** The movements table. Presentational only. */
export default function TransactionsTable({ rows, withRowFacts = false }: TransactionsTableProps) {
  return (
    <div className="table-scroll">
      <table className="table table--dense">
        <thead>
          <tr>
            <th scope="col">Fecha</th>
            <th scope="col">Referencia</th>
            <th scope="col">Comercio</th>
            <th scope="col">Categoría</th>
            <th scope="col">Cuenta</th>
            <th scope="col">Estado</th>
            <th scope="col" className="table__amount">
              Monto
            </th>
          </tr>
        </thead>
        <tbody data-transactions-body={withRowFacts ? '' : undefined}>
          {rows.map((tx) => (
            <tr
              key={tx.id}
              {...(withRowFacts && {
                'data-date': tx.dateMs,
                'data-amount': tx.amountCents,
                'data-category': tx.category,
                'data-search': `${tx.merchant} ${tx.id}`.toLowerCase(),
              })}
            >
              <td className="table__date">{formatDate(tx.dateMs)}</td>
              <td className="table__muted">{tx.id}</td>
              <td>{tx.merchant}</td>
              <td>{categoryLabel(tx.category)}</td>
              <td className="table__muted">{ACCOUNT_LABELS[tx.account]}</td>
              <td>
                <span className={`badge badge--${tx.status}`}>
                  {tx.status === 'pending' ? 'Pendiente' : 'Completado'}
                </span>
              </td>
              <td className={`table__amount ${tx.amountCents < 0 ? 'amount--out' : 'amount--in'}`}>
                {formatCents(tx.amountCents)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

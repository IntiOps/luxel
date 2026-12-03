// The movements table of Scenarios B and C (same DOM as examples/shared/ledger/render.mjs).
import { formatLedgerDate, STATUS_LABELS, TEXT } from '../../../ledger/catalog.mjs';
import { formatCents } from '../format';
import type { Movement } from '../ledgerClient';

export default function MovementsTable({ rows, bodyTestId }: { rows: readonly Movement[]; bodyTestId?: string }) {
  return (
    <div className="ledger-table-wrap">
      <table className="table ledger-table">
        <thead>
          <tr>
            {TEXT.columns.map((column) => (
              <th key={column} className={column === 'Monto' ? 'table__amount' : undefined}>
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody data-testid={bodyTestId}>
          {rows.map((m) => (
            <tr key={m.id}>
              <td className="table__date">{formatLedgerDate(m.bookedOn)}</td>
              <td>{m.description}</td>
              <td className="table__muted">{m.category}</td>
              <td className={m.amountCents > 0 ? 'table__amount amount--in' : 'table__amount amount--out'}>{formatCents(m.amountCents)}</td>
              <td>
                <span className={m.status === 'posted' ? 'badge badge--posted' : 'badge badge--pending'}>{STATUS_LABELS[m.status]}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

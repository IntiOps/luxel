import { formatCents } from '../format';
import type { TransferState } from '../transferClient';

/** Error / success message under a transfer form. */
export default function TransferNotice({ state }: { state: TransferState }) {
  return (
    <div aria-live="polite">
      {state.status === 'error' && (
        <p className="notice notice--error" role="alert" data-testid="error">
          {state.message}
        </p>
      )}
      {state.status === 'success' && (
        <p className="notice notice--success" data-testid="confirmation">
          Pago de <strong>{formatCents(state.receipt.amountCents)}</strong> a <strong>{state.receipt.recipient}</strong>{' '}
          autorizado. Nuevo saldo: <strong>{formatCents(state.receipt.newBalanceCents)}</strong>.
          <span className="notice__meta">Referencia {state.receipt.transactionId}</span>
        </p>
      )}
    </div>
  );
}

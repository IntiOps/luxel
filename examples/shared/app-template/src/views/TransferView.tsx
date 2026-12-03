// /transfer inside the app shell. Logic in transferClient.ts (shared with Scenario A).
import { formatCents } from '../format';
import { useTransfer } from '../transferClient';
import { useBenchmarkReport } from '../useBenchmarkReport';
import TransferNotice from './TransferNotice';

export interface TransferViewProps {
  /** Checking balance from the server (SSR render or /api/accounts). */
  initialBalanceCents: number;
  csrfToken: string;
  /** SPA only: label for the benchmark report. */
  variant?: string;
}

export default function TransferView({ initialBalanceCents, csrfToken, variant }: TransferViewProps) {
  useBenchmarkReport(variant);
  const { balanceCents, recipient, setRecipient, amount, setAmount, state, isLoading, submit } = useTransfer({
    initialBalanceCents,
    csrfToken,
  });

  return (
    <section className="card transfer">
      <header className="transfer__header">
        <h2>Pago seguro</h2>
        <p className="balance">
          <span className="balance__label">Saldo disponible · Cuenta corriente</span>
          <output className="balance__value" data-testid="balance">
            {formatCents(balanceCents)}
          </output>
        </p>
      </header>

      <form className="form" method="post" onSubmit={(event) => void submit(event)} noValidate>
        <label htmlFor="recipient">Destinatario o concepto</label>
        <input
          id="recipient"
          name="recipient"
          type="text"
          autoComplete="off"
          maxLength={80}
          value={recipient}
          onChange={(event) => setRecipient(event.target.value)}
          disabled={isLoading}
        />

        <label htmlFor="amount">Monto a transferir (USD)</label>
        <input
          id="amount"
          name="amount"
          type="number"
          inputMode="decimal"
          min="0.01"
          step="0.01"
          placeholder="0.00"
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
          disabled={isLoading}
        />

        <button className="button" type="submit" disabled={isLoading} aria-busy={isLoading}>
          {isLoading && <span className="spinner" aria-hidden="true" />}
          {isLoading ? 'Autorizando…' : 'Autorizar Pago'}
        </button>
      </form>

      <TransferNotice state={state} />
    </section>
  );
}

// Scenario A, "Transferencia Segura": the one page every implementation (01,
// 02, 04, 05 and Luxel) renders identically. Standalone card, no app shell.
// 04-vanilla and 05-htmx reproduce this exact markup by hand
// (examples/shared/scenario-a/markup.md lists it).
import { formatCents } from '../format';
import { useTransfer } from '../transferClient';
import { useBenchmarkReport } from '../useBenchmarkReport';
import TransferNotice from './TransferNotice';

export interface SecureTransferViewProps {
  initialBalanceCents: number;
  csrfToken: string;
  /** SPA only: label for the benchmark report. */
  variant?: string;
}

export default function SecureTransferView({ initialBalanceCents, csrfToken, variant }: SecureTransferViewProps) {
  useBenchmarkReport(variant);
  const { balanceCents, recipient, setRecipient, amount, setAmount, state, isLoading, submit } = useTransfer({
    initialBalanceCents,
    csrfToken,
  });

  return (
    <main className="scenario-a">
      <section className="card transfer" data-testid="secure-transfer">
        <header className="transfer__header">
          <h1>Transferencia Segura</h1>
          <p className="balance">
            <span className="balance__label">Saldo disponible</span>
            <output className="balance__value" data-testid="balance">
              {formatCents(balanceCents)}
            </output>
          </p>
        </header>

        <form className="form" method="post" onSubmit={(event) => void submit(event)} noValidate>
          <label htmlFor="recipient">Destinatario</label>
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

          <label htmlFor="amount">Monto</label>
          <input
            id="amount"
            name="amount"
            type="text"
            inputMode="decimal"
            autoComplete="off"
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
    </main>
  );
}

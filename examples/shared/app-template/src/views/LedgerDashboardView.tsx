// Scenario B, the dashboard (/dashboard, examples/shared/ledger/SPEC.md). The same DOM as
// examples/shared/ledger/render.mjs (05-htmx, 04-vanilla). 01 renders LedgerDashboardPage after
// fetching the JSON API; 02 renders the <main> and the title on the server and LedgerDashboardLive
// as an island with the server's first answer.
//
// Bars: an SVG per bar whose viewBox is the chart's scale (0..maxCents, from the server) and whose
// rect height is the section's cents; ledger.css stretches and flips it. No inline style (the CSPs
// forbid them) and nothing computed to draw it.
import { useEffect } from 'react';
import { captionText, TEXT } from '../../../ledger/catalog.mjs';
import { formatCents } from '../format';
import { type LedgerDashboard, useLedgerDashboard } from '../ledgerClient';
import { markInteractive } from '../metrics';
import MovementsTable from './MovementsTable';

function Kpi({ testid, label, cents }: { testid: string; label: string; cents: number }) {
  return (
    <div className="card ledger-kpi" data-testid={testid}>
      <span className="ledger-kpi__label">{label}</span>
      <span className="ledger-kpi__value">{formatCents(cents)}</span>
    </div>
  );
}

export function LedgerDashboardBody({ dashboard }: { dashboard: LedgerDashboard }) {
  const { kpis, recent, chart } = dashboard;
  return (
    <>
      <p className="ledger__caption" data-testid="caption">
        {captionText(kpis.count)}
      </p>
      <div className="ledger-kpis">
        <Kpi testid="kpi-income" label={TEXT.kpiIncome} cents={kpis.incomeCents} />
        <Kpi testid="kpi-spend" label={TEXT.kpiSpend} cents={kpis.spendCents} />
        <Kpi testid="kpi-net" label={TEXT.kpiNet} cents={kpis.netCents} />
      </div>
      <div className="ledger__grid">
        <section className="card panel ledger-panel" data-testid="recent">
          <h2 className="ledger__heading">{TEXT.recent}</h2>
          <MovementsTable rows={recent.rows} />
        </section>
        <section className="card panel ledger-panel" data-testid="chart">
          <h2 className="ledger__heading">{TEXT.chart}</h2>
          <ul className="ledger-bars">
            {chart.sections.map((section) => (
              <li className="ledger-bar" data-testid="bar" key={section.category}>
                <span className="ledger-bar__value">{formatCents(section.cents)}</span>
                <svg className="ledger-bar__plot" viewBox={`0 0 1 ${chart.maxCents}`} preserveAspectRatio="none" aria-hidden="true">
                  <rect className="ledger-bar__fill" width="1" height={section.cents} />
                </svg>
                <span className="ledger-bar__label">{section.category}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </>
  );
}

export interface LedgerDashboardLiveProps {
  /** The server's first answer (02), or null to fetch it (01). */
  initial: LedgerDashboard | null;
  /** SPA only: label for the benchmark report, sent once the data has rendered. */
  variant?: string;
  onUnauthorized?: () => void;
}

/** The part that changes: polls the server every 5 s and re-renders with a newer version. */
export function LedgerDashboardLive({ initial, variant, onUnauthorized }: LedgerDashboardLiveProps) {
  const dashboard = useLedgerDashboard(initial, onUnauthorized);
  const ready = dashboard !== null;
  useEffect(() => {
    if (ready && variant) markInteractive(variant, performance.now());
  }, [ready, variant]);
  return (
    <div className="ledger__body" id="ledger-dashboard">
      {dashboard ? <LedgerDashboardBody dashboard={dashboard} /> : <p className="panel__meta">{TEXT.loading}</p>}
    </div>
  );
}

/** The whole page (01). */
export default function LedgerDashboardPage(props: LedgerDashboardLiveProps) {
  return (
    <main className="ledger" data-testid="ledger-dashboard">
      <h1>{TEXT.dashboardTitle}</h1>
      <LedgerDashboardLive {...props} />
    </main>
  );
}

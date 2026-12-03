// Heavy view #1. Pure render (no state, no effects): Astro renders it on the
// server with zero JavaScript, the SPA renders it after fetching /api/dashboard.
import { categoryLabel } from '../catalog';
import { CategoryBars, MonthlyChart, SpendHeatmap } from '../components/charts';
import { formatCents, formatShortDate } from '../format';
import type { DashboardData } from '../types';
import { useBenchmarkReport } from '../useBenchmarkReport';

export interface DashboardViewProps {
  data: DashboardData;
  /** SPA only: label for the benchmark report. */
  variant?: string;
}

export default function DashboardView({ data, variant }: DashboardViewProps) {
  useBenchmarkReport(variant);
  const current = data.months[data.months.length - 1];
  const previous = data.months[data.months.length - 2];
  const spendDelta =
    current && previous && previous.spendCents > 0
      ? Math.round(((current.spendCents - previous.spendCents) / previous.spendCents) * 100)
      : 0;
  const yearIncome = data.months.reduce((sum, m) => sum + m.incomeCents, 0);
  const yearSpend = data.months.reduce((sum, m) => sum + m.spendCents, 0);
  const savingsRate = yearIncome > 0 ? Math.round(((yearIncome - yearSpend) / yearIncome) * 100) : 0;

  return (
    <div className="dashboard" data-testid="dashboard">
      <section className="kpis" aria-label="Indicadores">
        <article className="card kpi">
          <span className="kpi__label">Patrimonio neto</span>
          <strong className="kpi__value">{formatCents(data.totalBalanceCents)}</strong>
          <span className="kpi__meta">{data.accounts.length} productos</span>
        </article>
        <article className="card kpi">
          <span className="kpi__label">Gasto del mes</span>
          <strong className="kpi__value">{formatCents(current?.spendCents ?? 0)}</strong>
          <span className={`kpi__meta ${spendDelta > 0 ? 'kpi__meta--up' : 'kpi__meta--down'}`}>
            {spendDelta > 0 ? '+' : ''}
            {spendDelta}% vs. mes anterior
          </span>
        </article>
        <article className="card kpi">
          <span className="kpi__label">Ingresos del mes</span>
          <strong className="kpi__value">{formatCents(current?.incomeCents ?? 0)}</strong>
          <span className="kpi__meta">Nómina y abonos</span>
        </article>
        <article className="card kpi">
          <span className="kpi__label">Tasa de ahorro (12 m)</span>
          <strong className="kpi__value">{savingsRate}%</strong>
          <span className="kpi__meta">{data.pendingCount} movimientos pendientes</span>
        </article>
      </section>

      <section className="card panel panel--wide">
        <header className="panel__header">
          <h2>Ingresos y gastos</h2>
          <span className="legend">
            <span className="legend__item legend__item--income">Ingresos</span>
            <span className="legend__item legend__item--spend">Gastos</span>
          </span>
        </header>
        <MonthlyChart months={data.months} />
      </section>

      <section className="card panel">
        <header className="panel__header">
          <h2>Gasto por categoría</h2>
          <span className="panel__meta">Últimos 12 meses</span>
        </header>
        <CategoryBars categories={data.categories} />
      </section>

      <section className="card panel">
        <header className="panel__header">
          <h2>Cuentas</h2>
        </header>
        <ul className="accounts">
          {data.accounts.map((account) => (
            <li key={account.id} className="accounts__row">
              <span>
                <strong>{account.name}</strong>
                <small>{account.number}</small>
              </span>
              <span className={account.balanceCents < 0 ? 'amount amount--out' : 'amount'}>
                {formatCents(account.balanceCents)}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="card panel panel--wide">
        <header className="panel__header">
          <h2>Actividad diaria</h2>
          <span className="panel__meta">Gasto por día, último año</span>
        </header>
        <SpendHeatmap days={data.dailySpend} />
      </section>

      <section className="card panel panel--wide">
        <header className="panel__header">
          <h2>Últimos movimientos</h2>
        </header>
        <table className="table">
          <tbody>
            {data.recent.map((tx) => (
              <tr key={tx.id}>
                <td className="table__date">{formatShortDate(tx.dateMs)}</td>
                <td>{tx.merchant}</td>
                <td className="table__muted">{categoryLabel(tx.category)}</td>
                <td className={`table__amount ${tx.amountCents < 0 ? 'amount--out' : 'amount--in'}`}>
                  {formatCents(tx.amountCents)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

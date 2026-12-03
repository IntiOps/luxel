// Hand-drawn SVG charts: no chart library, so the bundle difference between the
// examples comes from the architecture, not from a dependency.
import { categoryLabel } from '../catalog';
import type { CategoryTotal, DailySpend, MonthSummary } from '../types';
import { formatCents, formatCompactCents, formatDate, formatMonth } from '../format';

/* ------------------------------------------------------------------ */
/* Monthly income vs spend (grouped bars)                              */
/* ------------------------------------------------------------------ */

export function MonthlyChart({ months }: { months: readonly MonthSummary[] }) {
  const width = 720;
  const height = 260;
  const pad = { top: 16, right: 12, bottom: 28, left: 56 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const max = Math.max(1, ...months.flatMap((m) => [m.incomeCents, m.spendCents]));
  const step = 10 ** Math.floor(Math.log10(max)) / 2;
  const top = Math.ceil(max / step) * step;
  const ticks = Array.from({ length: 5 }, (_, i) => (top / 4) * i);
  const y = (v: number): number => pad.top + plotH - (v / top) * plotH;

  const groupW = plotW / months.length;
  const barW = Math.min(18, groupW / 3);

  return (
    <svg
      className="chart"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label="Ingresos y gastos de los últimos 12 meses"
    >
      {ticks.map((tick) => (
        <g key={tick}>
          <line className="chart__grid" x1={pad.left} x2={width - pad.right} y1={y(tick)} y2={y(tick)} />
          <text className="chart__axis" x={pad.left - 8} y={y(tick)} textAnchor="end" dominantBaseline="middle">
            {formatCompactCents(tick)}
          </text>
        </g>
      ))}
      {months.map((m, i) => {
        const cx = pad.left + groupW * i + groupW / 2;
        return (
          <g key={m.monthMs}>
            <rect
              className="chart__bar chart__bar--income"
              x={cx - barW - 1}
              y={y(m.incomeCents)}
              width={barW}
              height={Math.max(0, pad.top + plotH - y(m.incomeCents))}
              rx={3}
            >
              <title>{`${formatMonth(m.monthMs)} · ingresos ${formatCents(m.incomeCents)}`}</title>
            </rect>
            <rect
              className="chart__bar chart__bar--spend"
              x={cx + 1}
              y={y(m.spendCents)}
              width={barW}
              height={Math.max(0, pad.top + plotH - y(m.spendCents))}
              rx={3}
            >
              <title>{`${formatMonth(m.monthMs)} · gastos ${formatCents(m.spendCents)}`}</title>
            </rect>
            <text className="chart__axis" x={cx} y={height - 8} textAnchor="middle">
              {formatMonth(m.monthMs)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Spend by category (horizontal bars)                                 */
/* ------------------------------------------------------------------ */

export function CategoryBars({ categories }: { categories: readonly CategoryTotal[] }) {
  const max = Math.max(1, ...categories.map((c) => c.spendCents));
  const total = categories.reduce((sum, c) => sum + c.spendCents, 0);
  return (
    <ul className="bars">
      {categories.map((c) => (
        <li key={c.category} className="bars__row">
          <span className="bars__label">{categoryLabel(c.category)}</span>
          {/* SVG geometry instead of an inline style: a strict CSP (style-src 'self') blocks style="" in SSR HTML. */}
          <svg className="bars__track" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true">
            <rect className="bars__fill" width={Math.max(0.5, (c.spendCents / max) * 100)} height="8" rx="4" />
          </svg>
          <span className="bars__value">
            {formatCents(c.spendCents)}
            <small>{Math.round((c.spendCents / total) * 100)}%</small>
          </span>
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------ */
/* Daily spend heatmap (52 weeks × 7 days)                             */
/* ------------------------------------------------------------------ */

export function SpendHeatmap({ days }: { days: readonly DailySpend[] }) {
  const cell = 12;
  const gap = 3;
  const weeks = Math.ceil(days.length / 7);
  const sorted = days.map((d) => d.spendCents).filter((v) => v > 0).sort((a, b) => a - b);
  const quantile = (q: number): number => sorted[Math.floor(q * (sorted.length - 1))] ?? 0;
  const thresholds = [quantile(0.25), quantile(0.5), quantile(0.75), quantile(0.92)];
  const level = (v: number): number => (v === 0 ? 0 : 1 + thresholds.filter((t) => v > t).length);

  return (
    <svg
      className="heatmap"
      viewBox={`0 0 ${weeks * (cell + gap)} ${7 * (cell + gap)}`}
      role="img"
      aria-label="Gasto diario del último año"
    >
      {days.map((d, i) => (
        <rect
          key={d.dateMs}
          className={`heatmap__cell heatmap__cell--${level(d.spendCents)}`}
          x={Math.floor(i / 7) * (cell + gap)}
          y={(i % 7) * (cell + gap)}
          width={cell}
          height={cell}
          rx={2}
        >
          <title>{`${formatDate(d.dateMs)} · ${formatCents(d.spendCents)}`}</title>
        </rect>
      ))}
    </svg>
  );
}

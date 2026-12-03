// Formatters pinned to UTC so the prerendered HTML (build machine) and the
// browser (any time zone) print the same dates and hydration never mismatches.

// Dollar part grouped by Intl; cents by integer arithmetic (money is never a float).
const grouped = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const compactCurrency = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  maximumFractionDigits: 1,
});
const shortDate = new Intl.DateTimeFormat('es', { day: '2-digit', month: 'short', timeZone: 'UTC' });
const fullDate = new Intl.DateTimeFormat('es', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const monthLabel = new Intl.DateTimeFormat('es', { month: 'short', timeZone: 'UTC' });

/** "$1,500.00" / "-$84.21" from integer cents. */
export function formatCents(cents: number): string {
  const abs = Math.abs(cents);
  const text = `$${grouped.format(Math.trunc(abs / 100))}.${String(abs % 100).padStart(2, '0')}`;
  return cents < 0 ? `-${text}` : text;
}
export const formatCompactCents = (cents: number): string => compactCurrency.format(cents / 100);
export const formatShortDate = (ms: number): string => shortDate.format(ms);
export const formatDate = (ms: number): string => fullDate.format(ms);
export const formatMonth = (ms: number): string => monthLabel.format(ms).replace('.', '');

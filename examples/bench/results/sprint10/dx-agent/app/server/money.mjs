// Soles with thousands separators: 150050 → "S/ 1,500.50". Integer cents in, text out; no floats.
// Used by the host (bindings.formatMoney) and by handlers that put an amount inside a text.
export const formatMoney = (cents) => {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const units = String((abs - (abs % 100)) / 100).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}S/ ${units}.${String(abs % 100).padStart(2, '0')}`;
};

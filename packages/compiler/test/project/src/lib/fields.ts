// Static data a view maps over at build time.
export const FIELDS = [
  { name: 'recipient', label: 'Destinatario', maxLength: 80 },
  { name: 'amount', label: 'Monto', maxLength: 16, type: 'decimal' as const },
];
export const SHOW_HINT = true;

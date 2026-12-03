// Static UI catalog: labels only, no user data.
import type { AccountId, CategoryId } from './types';

export const CATEGORIES: readonly { id: CategoryId; label: string }[] = [
  { id: 'income', label: 'Ingresos' },
  { id: 'groceries', label: 'Supermercado' },
  { id: 'dining', label: 'Restaurantes' },
  { id: 'transport', label: 'Transporte' },
  { id: 'utilities', label: 'Servicios' },
  { id: 'shopping', label: 'Compras' },
  { id: 'health', label: 'Salud' },
  { id: 'travel', label: 'Viajes' },
  { id: 'entertainment', label: 'Ocio' },
];

const CATEGORY_LABELS = new Map(CATEGORIES.map((c) => [c.id, c.label]));
export const categoryLabel = (id: CategoryId): string => CATEGORY_LABELS.get(id) ?? id;

export const ACCOUNT_LABELS: Record<AccountId, string> = {
  checking: 'Cuenta corriente',
  savings: 'Cuenta de ahorro',
  credit: 'Tarjeta de crédito',
};

/** Shown on the login page; checked only by the server. */
export const DEMO_CREDENTIALS = { username: 'demo', password: 'luxel-demo' } as const;

export const initials = (name: string): string =>
  name
    .split(/\s+/)
    .map((part) => part[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();

// The transfer business rules, in one place, for every implementation. HTTP
// layers (api.mjs for 01/02/04, 05-htmx's routes, the Luxel gateway's view
// adapter) parse their own wire format and then call this module; none of them
// re-implements a rule.

import { createHash } from 'node:crypto';
import { INITIAL_CHECKING_BALANCE_CENTS } from './data.mjs';
import { createMemoryStore } from './store/memory.mjs';

/** Same alphabet and bounds as a VSA eventId, so one key works for every wire format. */
export const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,64}$/;
export const MAX_RECIPIENT_LENGTH = 80;
export const MAX_AMOUNT_CENTS = 100_000_000; // $1,000,000.00: above it is a typo, not a payment.

/** @typedef {import('./store/store.d.mts').TransferStore} TransferStore */
/** @typedef {import('./store/store.d.mts').TransferResult} TransferResult */

/**
 * Validates the business input. Money is integer cents; anything else is invalid.
 * @param {{ recipient: unknown, amountCents: unknown }} input
 * @returns {{ ok: true, recipient: string, amountCents: number } | { ok: false, field: 'recipient' | 'amountCents', message: string }}
 */
export function validateTransfer({ recipient, amountCents }) {
  if (typeof recipient !== 'string' || recipient.trim() === '') {
    return { ok: false, field: 'recipient', message: 'Indica el destinatario.' };
  }
  const trimmed = recipient.trim();
  if (trimmed.length > MAX_RECIPIENT_LENGTH || /[\u0000-\u001F\u007F]/.test(trimmed)) {
    return { ok: false, field: 'recipient', message: 'El destinatario no es válido.' };
  }
  if (typeof amountCents !== 'number' || !Number.isSafeInteger(amountCents) || amountCents <= 0) {
    return { ok: false, field: 'amountCents', message: 'El monto debe ser mayor que cero.' };
  }
  if (amountCents > MAX_AMOUNT_CENTS) {
    return { ok: false, field: 'amountCents', message: 'El monto supera el máximo permitido.' };
  }
  return { ok: true, recipient: trimmed, amountCents };
}

/**
 * Parses a decimal amount typed by a person ("250", "250.5", "250.50") into
 * integer cents without floating point. Returns null when it is not one.
 * @param {unknown} value
 */
export function parseAmountToCents(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

/** @param {string} recipient @param {number} amountCents */
const requestHash = (recipient, amountCents) =>
  createHash('sha256').update(JSON.stringify([recipient, amountCents])).digest('base64url');

/** @param {TransferStore} store */
export function createTransferService(store) {
  return {
    store,
    /** @param {string} userId */
    getCheckingAccount: (userId) => store.getAccount(userId),

    /**
     * @param {string} userId
     * @param {{ recipient: unknown, amountCents: unknown, idempotencyKey: unknown, expectedVersion?: number }} input
     * @returns {Promise<TransferResult | { status: 'invalid', field: string, message: string }>}
     */
    async transfer(userId, { recipient, amountCents, idempotencyKey, expectedVersion }) {
      if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_KEY.test(idempotencyKey)) {
        return { status: 'invalid', field: 'idempotencyKey', message: 'Falta una clave de idempotencia válida.' };
      }
      const valid = validateTransfer({ recipient, amountCents });
      if (!valid.ok) return { status: 'invalid', field: valid.field, message: valid.message };
      return store.transfer({
        userId,
        recipient: valid.recipient,
        amountCents: valid.amountCents,
        idempotencyKey,
        requestHash: requestHash(valid.recipient, valid.amountCents),
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
      });
    },
  };
}

/**
 * The process-wide transfer service, created once from the environment and
 * shared through globalThis (Astro's server bundle and the host server load
 * separate copies of this module, like the session store).
 *   DATABASE_URL (+ LUXEL_PG_SCHEMA)  → PostgreSQL (the only option for servers);
 *   LUXEL_STORE=memory + NODE_ENV=test → in-memory (unit tests only);
 *   neither                            → null: transfer endpoints answer 503.
 * @returns {Promise<ReturnType<typeof createTransferService> | null>}
 */
export function getTransferService() {
  const g = /** @type {any} */ (globalThis);
  g.__LUXEL_TRANSFER_SERVICE__ ??= (async () => {
    if (process.env.LUXEL_STORE === 'memory') {
      if (process.env.NODE_ENV !== 'test') throw new Error('LUXEL_STORE=memory is only allowed with NODE_ENV=test');
      return createTransferService(createMemoryStore({ initialBalanceCents: INITIAL_CHECKING_BALANCE_CENTS }));
    }
    if (!process.env.DATABASE_URL) return null;
    const { createPostgresStore } = await import('./store/postgres.mjs');
    const store = await createPostgresStore({
      connectionString: process.env.DATABASE_URL,
      schema: process.env.LUXEL_PG_SCHEMA ?? 'public',
      initialBalanceCents: INITIAL_CHECKING_BALANCE_CENTS,
      poolSize: Number(process.env.LUXEL_PG_POOL ?? 10),
    });
    return createTransferService(store);
  })();
  return g.__LUXEL_TRANSFER_SERVICE__;
}

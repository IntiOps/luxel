// In-memory adapter with the same contract as postgres.mjs. FOR UNIT TESTS
// ONLY (CLAUDE.md decision 12): the servers refuse it unless LUXEL_STORE=memory
// and NODE_ENV=test. A per-user promise chain stands in for FOR UPDATE.

/**
 * @param {{ initialBalanceCents: number }} options
 * @returns {import('./store.d.mts').TransferStore}
 */
export function createMemoryStore({ initialBalanceCents }) {
  /** @type {Map<string, { balanceCents: number, version: number }>} */
  const accounts = new Map();
  /** @type {Map<string, { requestHash: string, result: import('./store.d.mts').TransferResult }>} */
  const keys = new Map();
  /** @type {Map<string, Promise<unknown>>} */
  const locks = new Map();
  let movementId = 0;

  const account = (userId) => {
    if (!accounts.has(userId)) accounts.set(userId, { balanceCents: initialBalanceCents, version: 0 });
    return /** @type {{ balanceCents: number, version: number }} */ (accounts.get(userId));
  };

  /** @template T @param {string} userId @param {() => T} work @returns {Promise<T>} */
  const serialized = (userId, work) => {
    const previous = locks.get(userId) ?? Promise.resolve();
    const next = previous.then(work, work);
    locks.set(userId, next.catch(() => {}));
    return next;
  };

  return {
    kind: 'memory',
    async getAccount(userId) {
      const { balanceCents, version } = account(userId);
      return { balanceCents, version };
    },
    transfer({ userId, recipient, amountCents, idempotencyKey, requestHash, expectedVersion }) {
      return serialized(userId, () => {
        const stored = keys.get(`${userId}\u0000${idempotencyKey}`);
        if (stored) {
          return stored.requestHash === requestHash ? { ...stored.result, replayed: true } : { status: 'idempotency_mismatch' };
        }
        const acc = account(userId);
        /** @type {import('./store.d.mts').TransferResult} */
        let result;
        if (expectedVersion !== undefined && expectedVersion !== acc.version) {
          result = { status: 'state_conflict', balanceCents: acc.balanceCents, version: acc.version };
        } else if (amountCents > acc.balanceCents) {
          result = { status: 'insufficient_funds', balanceCents: acc.balanceCents, version: acc.version };
        } else {
          acc.balanceCents -= amountCents;
          acc.version += 1;
          movementId += 1;
          result = {
            status: 'ok',
            transactionId: `TX-${String(movementId).padStart(8, '0')}`,
            amountCents,
            recipient,
            balanceCents: acc.balanceCents,
            version: acc.version,
          };
        }
        keys.set(`${userId}\u0000${idempotencyKey}`, { requestHash, result });
        return { ...result, replayed: false };
      });
    },
    async close() {},
  };
}

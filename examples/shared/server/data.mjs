// Mock banking data. Server-only: it is read by the API (SPA) and by Astro's
// server render, and is never part of a client bundle — in v1 the generator
// shipped to every browser, which is the same as publishing the data.
//
// Generated from a fixed seed and a fixed reference date, so every request,
// every example and v1/v2 see exactly the same rows (same sequence as v1).
// Plain JS + JSDoc so plain Node can run it; types in data.d.mts.

/** 30 Nov 2026 00:00 UTC. */
export const REFERENCE_DATE_MS = Date.UTC(2026, 10, 30);
const DAY_MS = 86_400_000;

export const TRANSACTION_COUNT = 2_000;
export const INITIAL_CHECKING_BALANCE_CENTS = 150_000;
const SEED = 20_261_130;
/** Keeps a year of spending at roughly 80% of income. */
const SPEND_SCALE = 0.6;

/** @typedef {import('../app-template/src/types').Transaction} Transaction */
/** @typedef {import('../app-template/src/types').Account} Account */
/** @typedef {import('../app-template/src/types').DashboardData} DashboardData */
/** @typedef {import('../app-template/src/types').SpendCategoryId} SpendCategoryId */

/**
 * @typedef {{ id: SpendCategoryId, minCents: number, maxCents: number, weight: number,
 *             merchants: readonly string[] }} SpendCategory
 */

/** @type {readonly SpendCategory[]} */
const SPEND_CATEGORIES = [
  { id: 'groceries', minCents: 1_200, maxCents: 18_000, weight: 24, merchants: ['Mercado Central', 'SuperFresh', 'La Canasta', 'BioMarket'] },
  { id: 'dining', minCents: 900, maxCents: 9_500, weight: 20, merchants: ['Café Andino', 'Sushi Nikkei', 'La Parrilla', 'Pizzería Roma', 'Taquería 24h'] },
  { id: 'transport', minCents: 250, maxCents: 4_500, weight: 16, merchants: ['Metro Card', 'RideNow', 'Gasolinera Norte', 'Parking Plaza'] },
  { id: 'utilities', minCents: 3_000, maxCents: 16_000, weight: 6, merchants: ['Luz del Sur', 'Agua Potable SA', 'FibraNet', 'Telefonía Móvil'] },
  { id: 'shopping', minCents: 1_500, maxCents: 38_000, weight: 12, merchants: ['TecnoStore', 'Moda Urbana', 'Librería Central', 'HomeCenter'] },
  { id: 'health', minCents: 1_800, maxCents: 22_000, weight: 5, merchants: ['Farmacia Vida', 'Clínica San José', 'Óptica Visión'] },
  { id: 'travel', minCents: 6_000, maxCents: 95_000, weight: 3, merchants: ['AeroSur', 'Hotel Costa', 'BookStay'] },
  { id: 'entertainment', minCents: 800, maxCents: 7_500, weight: 14, merchants: ['CineMax', 'StreamPlus', 'Teatro Municipal', 'GameZone'] },
];
const TOTAL_WEIGHT = SPEND_CATEGORIES.reduce((sum, c) => sum + c.weight, 0);

/**
 * Small, fast, seedable PRNG (mulberry32).
 * @param {number} seed
 */
function createRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * @template T
 * @param {readonly T[]} items
 * @param {() => number} random
 * @returns {T}
 */
function pick(items, random) {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error('pick() on an empty list');
  return item;
}

/** @param {() => number} random */
function pickSpendCategory(random) {
  let roll = random() * TOTAL_WEIGHT;
  for (const category of SPEND_CATEGORIES) {
    roll -= category.weight;
    if (roll < 0) return category;
  }
  return /** @type {SpendCategory} */ (SPEND_CATEGORIES[SPEND_CATEGORIES.length - 1]);
}

/** @type {readonly Transaction[] | undefined} */
let cache;

/**
 * One year of activity ending on REFERENCE_DATE_MS, newest first.
 * @returns {readonly Transaction[]}
 */
export function getTransactions() {
  if (cache) return cache;
  const random = createRandom(SEED);
  /** @type {Transaction[]} */
  const rows = [];

  // Payroll on the 1st and the 15th of each of the last 12 months.
  const reference = new Date(REFERENCE_DATE_MS);
  for (let m = 0; m < 12; m += 1) {
    for (const day of [1, 15]) {
      const dateMs = Date.UTC(reference.getUTCFullYear(), reference.getUTCMonth() - m, day, 9);
      if (dateMs > REFERENCE_DATE_MS) continue;
      rows.push({
        id: '',
        dateMs,
        merchant: 'Nómina Intiops',
        category: 'income',
        account: 'checking',
        amountCents: 520_000 + Math.round(random() * 8_000),
        status: 'completed',
      });
    }
  }

  while (rows.length < TRANSACTION_COUNT) {
    const dateMs = REFERENCE_DATE_MS - Math.floor(random() * 365 * DAY_MS);
    if (random() < 0.03) {
      rows.push({
        id: '',
        dateMs,
        merchant: pick(['Transferencia recibida', 'Reembolso'], random),
        category: 'income',
        account: 'checking',
        amountCents: 2_000 + Math.round(random() * 45_000),
        status: 'completed',
      });
      continue;
    }
    const category = pickSpendCategory(random);
    const amount = Math.round(
      SPEND_SCALE * (category.minCents + random() * (category.maxCents - category.minCents)),
    );
    rows.push({
      id: '',
      dateMs,
      merchant: pick(category.merchants, random),
      category: category.id,
      account: random() < 0.62 ? 'credit' : 'checking',
      amountCents: -amount,
      status: REFERENCE_DATE_MS - dateMs < 3 * DAY_MS && random() < 0.5 ? 'pending' : 'completed',
    });
  }

  rows.sort((a, b) => b.dateMs - a.dateMs);
  rows.forEach((row, index) => {
    row.id = `TX-${String(TRANSACTION_COUNT - index).padStart(5, '0')}`;
  });
  cache = Object.freeze(rows);
  return cache;
}

/**
 * The user's accounts. The checking balance lives in the session, because
 * transfers change it.
 * @param {number} checkingBalanceCents
 * @returns {Account[]}
 */
export function getAccounts(checkingBalanceCents) {
  return [
    { id: 'checking', name: 'Cuenta corriente', number: '•••• 4821', balanceCents: checkingBalanceCents },
    { id: 'savings', name: 'Cuenta de ahorro', number: '•••• 7730', balanceCents: 1_284_050 },
    { id: 'credit', name: 'Tarjeta de crédito', number: '•••• 1096', balanceCents: -84_213 },
  ];
}

/**
 * @param {number} checkingBalanceCents
 * @returns {DashboardData}
 */
export function getDashboardData(checkingBalanceCents) {
  const transactions = getTransactions();
  const accounts = getAccounts(checkingBalanceCents);
  const reference = new Date(REFERENCE_DATE_MS);

  const months = Array.from({ length: 12 }, (_, i) => ({
    monthMs: Date.UTC(reference.getUTCFullYear(), reference.getUTCMonth() - 11 + i, 1),
    incomeCents: 0,
    spendCents: 0,
  }));
  const monthIndex = new Map(months.map((m, i) => [m.monthMs, i]));

  /** @type {Map<SpendCategoryId, number>} */
  const categoryTotals = new Map();
  const days = 364;
  const firstDayMs = REFERENCE_DATE_MS - (days - 1) * DAY_MS;
  const daily = Array.from({ length: days }, (_, i) => ({ dateMs: firstDayMs + i * DAY_MS, spendCents: 0 }));
  let pendingCount = 0;

  for (const tx of transactions) {
    const date = new Date(tx.dateMs);
    const month = months[monthIndex.get(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)) ?? -1];
    if (tx.status === 'pending') pendingCount += 1;
    if (tx.amountCents >= 0) {
      if (month) month.incomeCents += tx.amountCents;
      continue;
    }
    const spend = -tx.amountCents;
    if (month) month.spendCents += spend;
    if (tx.category !== 'income') {
      categoryTotals.set(tx.category, (categoryTotals.get(tx.category) ?? 0) + spend);
    }
    const day = daily[Math.floor((tx.dateMs - firstDayMs) / DAY_MS)];
    if (day) day.spendCents += spend;
  }

  return {
    totalBalanceCents: accounts.reduce((sum, a) => sum + a.balanceCents, 0),
    accounts,
    months,
    categories: [...categoryTotals]
      .map(([category, spendCents]) => ({ category, spendCents }))
      .sort((a, b) => b.spendCents - a.spendCents),
    dailySpend: daily,
    recent: transactions.slice(0, 8),
    pendingCount,
  };
}

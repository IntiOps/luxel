// Each user's suppliers, in this process's memory (lost on restart). Shared by the supplier-form
// view (registers) and the suppliers view (lists, toggles, deletes). Every read returns the version
// of what it read; every write moves the version.
import { randomBytes } from 'node:crypto';

const DEMO = [
  'Andes Trading', 'Pacific Foods', 'Inca Textiles', 'Lima Hardware', 'Cusco Coffee Co',
  'Arequipa Steel', 'Nazca Paper', 'Titicaca Fisheries', 'Amazon Timber', 'Callao Logistics',
  'Trujillo Glass', 'Piura Cotton', 'Chiclayo Sugar', 'Huaraz Minerals', 'Puno Wool',
  'Tacna Electronics', 'Iquitos Rubber', 'Ica Vineyards', 'Ayacucho Crafts', 'Cajamarca Dairy',
  'Moquegua Copper', 'Tumbes Shrimp', 'Ucayali Cocoa',
];

const books = new Map();
const bookOf = (userId) => {
  let book = books.get(userId);
  if (!book) {
    book = {
      version: 1,
      // Newest first. Demo data: deterministic tax ids and credit limits; ids are random, so one
      // user's supplier id never names another user's supplier.
      suppliers: DEMO.map((name, i) => ({
        id: `s${randomBytes(6).toString('hex')}`,
        name,
        taxId: String(20100000000 + (i + 1) * 7919),
        email: `contact${i + 1}@example.com`,
        creditCents: (i + 1) * 125050,
        active: i % 4 !== 3,
      })),
    };
    books.set(userId, book);
  }
  return book;
};

export const supplierOps = {
  /** One page of the suppliers whose name contains `q` (case-insensitive), the total and the version. */
  page(userId, q, page, size) {
    const book = bookOf(userId);
    const needle = q.trim().toLowerCase();
    const found = needle === '' ? book.suppliers : book.suppliers.filter((s) => s.name.toLowerCase().includes(needle));
    const total = found.length;
    const pages = Math.max(1, Math.ceil(total / size));
    const current = Math.min(Math.max(1, page), pages);
    return { rows: found.slice((current - 1) * size, current * size), total, pages, page: current, version: book.version };
  },
  add(userId, { name, taxId, email, creditCents }) {
    const book = bookOf(userId);
    const supplier = { id: `s${randomBytes(6).toString('hex')}`, name, taxId, email, creditCents, active: true };
    book.suppliers.unshift(supplier);
    book.version += 1;
    return supplier;
  },
  setActive(userId, id, active) {
    const book = bookOf(userId);
    const s = book.suppliers.find((x) => x.id === id);
    if (!s) return null;
    s.active = active;
    book.version += 1;
    return { supplier: s, version: book.version };
  },
  remove(userId, id) {
    const book = bookOf(userId);
    book.suppliers = book.suppliers.filter((s) => s.id !== id);
    book.version += 1;
  },
  /** Object authorization: the ids among `ids` that belong to this user. */
  owned(userId, ids) {
    const mine = new Set(bookOf(userId).suppliers.map((s) => s.id));
    return ids.filter((id) => mine.has(id));
  },
};

// Monthly purchase totals in integer cents, per year (demo data, the same for every user).
const PURCHASES = {
  2025: [1250000, 980050, 1430000, 1105075, 1620000, 1875000, 1540025, 1390000, 1710000, 2015050, 1830000, 2250000],
  2026: [1480000, 1325000, 1690050, 1550000, 1905000, 2120075, 1980000, 1765000, 2045000, 2310000, 2190025, 2640000],
};

export const purchaseOps = {
  years: () => Object.keys(PURCHASES).map(Number),
  /** The 12 months of a year, their maximum (the chart's scale, at least 1) and the total. */
  year(year) {
    const months = PURCHASES[year];
    if (!months) return null;
    return { months, max: Math.max(1, ...months), total: months.reduce((a, b) => a + b, 0) };
  },
};

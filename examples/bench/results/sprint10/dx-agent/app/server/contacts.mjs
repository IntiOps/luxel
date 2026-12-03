// The demo's data: each user's contacts, in this process's memory (lost on restart). Replace it
// with your database; keep the same shape: every read returns the version of what it read, and
// every write moves the version.
import { randomBytes } from 'node:crypto';

const books = new Map();
const bookOf = (userId) => {
  let book = books.get(userId);
  if (!book) {
    book = { version: 1, contacts: [] };
    books.set(userId, book);
  }
  return book;
};

export const contactOps = {
  /** One page (newest first), the total and the version, read together. */
  page(userId, page, size) {
    const book = bookOf(userId);
    const total = book.contacts.length;
    const rows = book.contacts.slice((page - 1) * size, page * size);
    return { rows, total, version: book.version };
  },
  add(userId, { name, email, addedAt }) {
    const book = bookOf(userId);
    const contact = { id: `c${randomBytes(6).toString('hex')}`, name, email, addedAt };
    book.contacts.unshift(contact);
    book.version += 1;
    return contact;
  },
  remove(userId, id) {
    const book = bookOf(userId);
    book.contacts = book.contacts.filter((c) => c.id !== id);
    book.version += 1;
  },
  /** Object authorization: the ids among `ids` that belong to this user. */
  owned(userId, ids) {
    const mine = new Set(bookOf(userId).contacts.map((c) => c.id));
    return ids.filter((id) => mine.has(id));
  },
};

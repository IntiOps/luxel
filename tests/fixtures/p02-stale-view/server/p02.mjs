// P0.2 fixture data: each user's contacts and the selection kept for the session (the pattern the guides prescribed
// before 0.2.0: "the handler stores the selection and returns ctx.navigate('detail')"). In memory; the test imports
// this same module (one process) to set scenarios and read what was written.
const books = new Map(); // userId -> { version, contacts: [{ id, name }] }
const selection = new Map(); // userId -> contact id
const pickerVersions = new Map();
export const counters = { mark: 0, resolve: 0 };

const bookOf = (userId) => {
  const known = books.get(userId);
  if (known) return known;
  const book = { version: 1, contacts: [] };
  books.set(userId, book);
  return book;
};
export function scenario(userId, contacts) {
  books.set(userId, { version: bookOf(userId).version + 1, contacts: contacts.map(([id, name]) => ({ id, name })) });
  selection.delete(userId);
  counters.mark = 0;
  counters.resolve = 0;
  pickerVersions.set(userId, pickVersion(userId) + 1);
}
export const list = (userId) => bookOf(userId).contacts;
export const version = (userId) => bookOf(userId).version;
export const advanceVersion = (userId) => { bookOf(userId).version += 1; };
export const owned = (userId, ids) => ids.filter((id) => bookOf(userId).contacts.some((c) => c.id === id));
export const select = (userId, id) => selection.set(userId, id);
export const selected = (userId) => bookOf(userId).contacts.find((c) => c.id === selection.get(userId));

export const pickVersion = (userId) => pickerVersions.get(userId) ?? 1;
export function choose(userId, id) {
  select(userId, id);
  const next = pickVersion(userId) + 1;
  pickerVersions.set(userId, next);
  return next;
}
export function resolveSelection({ session }) {
  counters.resolve += 1;
  return selection.get(session.userId) ?? null;
}
export function mark(userId, id) {
  const contact = list(userId).find((record) => record.id === id);
  if (!contact) return null;
  counters.mark += 1;
  contact.name = `${contact.name} [marked]`;
  advanceVersion(userId);
  return contact;
}
export const actionItems = (userId) => {
  const contact = selected(userId);
  return contact ? [{ id: contact.id, label: `Mark ${contact.name}` }] : [];
};

// The fixture's two users (a test fixture: fixed passwords, compared in constant time).
import { timingSafeEqual } from 'node:crypto';

const USERS = new Map([
  ['demo', { id: 'u-demo', name: 'Demo User', roles: ['user'], password: 'demo-password' }],
  ['root', { id: 'u-root', name: 'Root User', roles: ['user', 'admin'], password: 'root-password' }],
]);

export function checkCredentials(username, password) {
  const user = USERS.get(username.trim().toLowerCase());
  const expected = Buffer.from((user?.password ?? 'no-such-user-password').padEnd(64, '\0'));
  const given = Buffer.from(String(password).slice(0, 64).padEnd(64, '\0'));
  const match = given.length === expected.length && timingSafeEqual(given, expected);
  return user && match ? user : null;
}

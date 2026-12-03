// The app's users. Replace this with your user store (a table with password hashes).
//
// Passwords are kept as scrypt hashes. A sign-in does the SAME work for an unknown user (against a
// dummy hash) and answers the same thing, so neither the answer nor its time tells who exists.
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const KEY_BYTES = 32;

async function withPassword(password) {
  const salt = randomBytes(16);
  return { salt, hash: await derive(password, salt, KEY_BYTES) };
}

// Development only: there is no demo user when AEGIS_ENV=production.
// A second development user lets the tests check object authorization across users.
const users = new Map(
  process.env.AEGIS_ENV === 'production'
    ? []
    : [
        ['demo', { id: 'u-demo', name: 'Demo User', ...(await withPassword('demo-password')) }],
        ['other', { id: 'u-other', name: 'Other User', ...(await withPassword('other-password')) }],
      ],
);
const DUMMY = await withPassword(randomBytes(16).toString('base64url'));

/** The user, or null. Same work and same answer whether the user exists or not. */
export async function checkCredentials(username, password) {
  const user = users.get(username.trim().toLowerCase());
  const record = user ?? DUMMY;
  const given = await derive(password, record.salt, KEY_BYTES);
  const match = timingSafeEqual(given, record.hash);
  return user && match ? user : null;
}

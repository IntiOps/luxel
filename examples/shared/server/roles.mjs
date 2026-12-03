// The lab's roles and scopes (Sprint 7). Kept apart from the user records so the baselines'
// session answers do not change by a byte. Two roles for the authorization matrix: demo is an
// operator of the north zone, demo2 a reader of the south zone; both keep the customer role of
// Scenario A and D-mini.

/** @type {Readonly<Record<string, { roles: readonly string[], zone: string }>>} */
const PEOPLE = Object.freeze({
  'usr-1001': Object.freeze({ roles: Object.freeze(['customer', 'operator']), zone: 'norte' }),
  'usr-1002': Object.freeze({ roles: Object.freeze(['customer', 'reader']), zone: 'sur' }),
});

/** @param {string | null | undefined} userId @returns {readonly string[]} */
export const rolesOf = (userId) => (userId && PEOPLE[userId]?.roles) || [];

/** The agencies a user may see and act on are those of their zone. @param {string | null | undefined} userId */
export const zoneOf = (userId) => (userId && PEOPLE[userId]?.zone) || null;

/** Every role the lab knows (the authorization matrix sends events with each of them, and none). */
export const LAB_ROLES = Object.freeze(['customer', 'operator', 'reader']);

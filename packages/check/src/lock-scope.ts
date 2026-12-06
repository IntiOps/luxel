// P4 (ADR-068): one rule (LUXEL-E067) for luxel build (the contract) and luxel check (.luxel/events.json).

/** The lock scopes a view may declare: the whole view (every user) or one user of the view. */
export const LOCK_SCOPE_KINDS = Object.freeze(['view', 'user'] as const);

/**
 * The problem with a view's lock scope, or null: a view with a write event (not `effect: 'read'`) declares
 * `lockScope: 'view' | 'user'`; any other value is refused on every view. `effectOf` reads an event's effect.
 */
export function lockScopeProblem(viewId: string, view: { events?: unknown; lockScope?: unknown }, effectOf: (event: unknown) => unknown): { message: string; suggestion: string } | null {
  const suggestion = `Declare lockScope: 'user' when the view shows the signed-in user's own state, or lockScope: 'view' when its users share it, in the view's contract (s.define({ lockScope }) in a screen), and rebuild. ADR-068.`;
  if (view.lockScope !== undefined && !(LOCK_SCOPE_KINDS as readonly unknown[]).includes(view.lockScope)) return { message: `View "${viewId}": lockScope must be "view" or "user".`, suggestion };
  const events = typeof view.events === 'object' && view.events !== null && !Array.isArray(view.events) ? Object.entries(view.events) : [];
  const write = events.find(([, event]) => effectOf(event) !== 'read')?.[0];
  if (write === undefined || view.lockScope !== undefined) return null;
  return { message: `View "${viewId}" has the write event "${write}" and declares no lockScope: every write is compared with the current version under the lock scope its view declares, and there is no default.`, suggestion };
}

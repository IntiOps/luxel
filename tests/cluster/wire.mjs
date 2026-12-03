// The event request of the protocol version under test, for the cluster tests (Sprint 9: one place).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';

/** Sprint 11 (VSA 0.9, ADR-050): whether the lab manifest declares event `index` of `viewId` a read. */
const isRead = (viewId, index) => JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'examples', '03-luxel', 'manifests', `${viewId}.json`), 'utf8')).events[index]?.read === true;

export const VSA = PROTOCOL_VERSION;

/**
 * Headers and body of an event for a page `p` ({ version, token, csrf }) of `viewId`.
 * VSA 0.8 (ADR-042): the page's context (view token, CSRF) travels in headers; the body carries
 * what changes.
 */
export function eventRequest(origin, cookie, p, viewId, index, eventId, inputs) {
  const headers = { Origin: origin, Cookie: cookie, 'X-CSRF-Token': p.csrf, 'Content-Type': 'application/json' };
  if (VSA.startsWith('0.7.')) return { headers, body: JSON.stringify([VSA, viewId, index, eventId, p.version, p.token, inputs]) };
  // 0.9: a read carries no event id.
  return { headers: { ...headers, Avt: p.token }, body: JSON.stringify([VSA, viewId, index, ...(isRead(viewId, index) ? [] : [eventId]), p.version, inputs]) };
}

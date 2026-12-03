// The token verifiers: a form token and a view token verify only when they are exactly what the
// gateway minted for that view, build (and session), and are not expired. Invariant: a token that
// differs from a minted one in any byte never verifies; nothing throws.
import { Finding, pkg, reader } from './common.mjs';

const { mintFormToken, mintViewToken, parseViewKeys, verifyFormToken, verifyViewToken, sessionBinding } = await pkg('gateway');
const keys = parseViewKeys(`k1:${Buffer.alloc(32, 1).toString('base64')},k2:${Buffer.alloc(32, 2).toString('base64')}`);
const NOW = 1_800_000_000_000;
const formClaims = { viewId: 'login', buildId: 'abcdef012345.0123456789abcdef', nonce: 'AAAAAAAAAAAAAAAAAAAAAA', issuedAt: NOW - 1000, expiresAt: NOW + 120_000 };
const form = mintFormToken(keys, formClaims);
const binding = sessionBinding('session-id-for-fuzzing-0000000000000000000');
const view = mintViewToken(keys, { viewId: 'contacts', buildId: 'abcdef012345.0123456789abcdef', sessionBinding: binding, issuedAt: NOW - 1000, expiresAt: NOW + 900_000 });

export function fuzz(data) {
  const r = reader(data);
  const mode = r.int(4);
  let token;
  if (mode === 0) token = r.rest();
  else {
    // A minted token, changed in one place (or not at all).
    const base = mode === 1 ? form : view;
    const at = r.int(base.length + 1);
    const change = r.int(4);
    const piece = r.string(4);
    token = change === 0 ? base : change === 1 ? base.slice(0, at) + piece + base.slice(at) : change === 2 ? base.slice(0, at) + base.slice(at + 1) : base.slice(0, at) + piece + base.slice(at + 1);
  }
  const f = verifyFormToken(keys, token, { viewId: 'login', buildId: formClaims.buildId, now: NOW });
  const v = verifyViewToken(keys, token, { viewId: 'contacts', buildId: formClaims.buildId, sessionBinding: binding, now: NOW });
  if (f.ok && token !== form) throw new Finding(`a changed form token verified: ${JSON.stringify(token)}`);
  if (v.ok && token !== view) throw new Finding(`a changed view token verified: ${JSON.stringify(token)}`);
  // Bound to view and build: the minted form token fails for another view or build.
  if (token === form && verifyFormToken(keys, token, { viewId: 'other', buildId: formClaims.buildId, now: NOW }).ok) throw new Finding('a form token verified for another view');
  if (token === view && verifyViewToken(keys, token, { viewId: 'contacts', buildId: 'x', sessionBinding: binding, now: NOW }).ok) throw new Finding('a view token verified for another build');
}

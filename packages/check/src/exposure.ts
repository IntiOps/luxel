// Exposure detectors (H-EXPOSURE, ADR-020): what must never reach a public output (a manifest, a
// template, a slot map, a stylesheet, an SVG, a page shell) or a dynamic surface. Each finding
// names the detector, so a report says WHY something is a leak.
import type { Policies } from './policies.js';

export interface Finding {
  code: 'LUXEL-E027' | 'LUXEL-E036' | 'LUXEL-E037' | 'LUXEL-E038';
  what: string;
  /** The matched text, redacted (enough to find it, not enough to reuse it). */
  match: string;
  index: number;
}

/** Built-in secret patterns: well-known key formats, private keys, tokens, credentials in URLs. */
export const SECRET_PATTERNS: readonly { name: string; pattern: RegExp }[] = [
  { name: 'AWS access key id', pattern: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: 'private key block', pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/ },
  { name: 'JSON Web Token', pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/ },
  { name: 'Stripe secret key', pattern: /\b(sk|rk)_(live|test)_[0-9A-Za-z]{16,}\b/ },
  { name: 'GitHub token', pattern: /\b(ghp|gho|ghu|ghs|ghr)_[0-9A-Za-z]{30,}\b/ },
  { name: 'Slack token', pattern: /\bxox[abprs]-[0-9A-Za-z-]{10,}\b/ },
  { name: 'Google API key', pattern: /\bAIza[0-9A-Za-z_-]{35}/ },
  { name: 'credentials in a URL', pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@"']+:[^\s/@"']+@[^\s"']+/i },
  { name: 'PostgreSQL connection string', pattern: /\bpostgres(?:ql)?:\/\/[^\s"']+/i },
  // Sprint 12 (found by the documentation site): a value read from the environment is not a secret.
  { name: 'password assignment', pattern: /\b(?:password|passwd|secret|api[_-]?key)\s*[=:]\s*["']?(?!process\.env\.)[^\s"'<>]{6,}/i },
];

const redact = (text: string) => (text.length <= 8 ? `${text.slice(0, 2)}…` : `${text.slice(0, 6)}…(${text.length})`);

/** "*.internal" → a regular expression on host names; "10.0.*" on dotted prefixes. */
function hostPattern(spec: string): RegExp {
  // "*" stands for one or more DNS labels ("*.internal" matches api.payments.internal).
  const escaped = spec.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*');
  return new RegExp(`(?<![A-Za-z0-9.-])${escaped}(?![A-Za-z0-9-])`, 'i');
}

export interface ExposureContext {
  /** Server state paths (bind paths of the contract): server-side names. */
  serverPaths: readonly string[];
  policies: Policies;
  /** Environment to read secret values from (default process.env). */
  env?: Readonly<Record<string, string | undefined>>;
}

/** Everything in `text` that must not be public. */
export function findExposures(text: string, ctx: ExposureContext): Finding[] {
  const findings: Finding[] = [];
  const add = (code: Finding['code'], what: string, match: string, index: number) => findings.push({ code, what, match: redact(match), index });
  for (const path of ctx.serverPaths) {
    const i = text.indexOf(path);
    if (i >= 0) add('LUXEL-E027', `server state path "${path}"`, path, i);
  }
  for (const name of ctx.policies.exposure?.serverOnly ?? []) {
    const i = text.indexOf(name);
    if (i >= 0) add('LUXEL-E027', `server-only name "${name}"`, name, i);
  }
  for (const { name, pattern } of SECRET_PATTERNS) {
    const m = pattern.exec(text);
    if (m) add('LUXEL-E036', name, m[0], m.index);
  }
  for (const source of ctx.policies.exposure?.secrets ?? []) {
    const m = new RegExp(source).exec(text);
    if (m) add('LUXEL-E036', `declared secret pattern /${source}/`, m[0], m.index);
  }
  for (const host of ctx.policies.exposure?.internalHosts ?? []) {
    const m = hostPattern(host).exec(text);
    if (m) add('LUXEL-E037', `internal host (${host})`, m[0], m.index);
  }
  const env = ctx.env ?? process.env;
  for (const name of ['LUXEL_VIEW_KEYS', 'DATABASE_URL', ...(ctx.policies.exposure?.secretEnv ?? [])]) {
    const raw = env[name];
    if (!raw) continue;
    // A key list is "kid:secret,…": each secret is looked for on its own too.
    const values = [raw, ...raw.split(/[,:]/).filter((part) => part.length >= 16)];
    for (const value of values) {
      if (value.length < 8) continue;
      const i = text.indexOf(value);
      if (i >= 0) {
        add('LUXEL-E038', `the value of ${name}`, value, i);
        break;
      }
    }
  }
  return findings;
}

/** 1-based line and column of an index (for diagnostics on a public output). */
export function lineColumn(text: string, index: number): { line: number; column: number } {
  const before = text.slice(0, Math.max(0, index));
  const line = before.split('\n').length;
  return { line, column: index - before.lastIndexOf('\n') };
}

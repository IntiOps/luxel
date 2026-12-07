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

/* ── the forms of a public file a client can receive (0.2.0-beta.1, review of D2) ─────────────── */

// A public output is read by a parser, and each parser decodes: a CSS identifier written
// `demo\.heading` IS `demo.heading` for the browser, like `demo&#46;heading` in markup or
// "demo.heading" in JSON. A scan of the text as written alone misses all of them, so both
// exposure checks (the build's and `luxel check`'s) read every public file in each of these forms.

/** A decoded text and, for each of its characters, the index in the text it was decoded from. */
interface Decoded {
  text: string;
  origin: number[];
}

/** Replaces every match of `pattern` that `value` decodes; null when nothing was decoded. */
function decodeWith(text: string, pattern: RegExp, value: (match: RegExpExecArray) => string | null): Decoded | null {
  let out = '';
  const origin: number[] = [];
  let last = 0;
  let changed = false;
  const copy = (from: number, to: number) => {
    out += text.slice(from, to);
    for (let i = from; i < to; i += 1) origin.push(i);
  };
  pattern.lastIndex = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const decoded = value(match);
    if (decoded === null) continue;
    copy(last, match.index);
    out += decoded;
    for (let i = 0; i < decoded.length; i += 1) origin.push(match.index);
    last = match.index + match[0].length;
    changed = true;
  }
  if (!changed) return null;
  copy(last, text.length);
  return { text: out, origin };
}

/** Zero, a surrogate and a number above U+10FFFF are U+FFFD for the CSS and the HTML tokenizers alike. */
const scalar = (value: number): string => (!Number.isFinite(value) || value === 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff) ? '\ufffd' : String.fromCodePoint(value));

/**
 * CSS escapes (CSS Syntax, "consume an escaped code point"): a backslash and one to six hex digits
 * with one optional white space after them, a backslash and any other character (that character),
 * and a backslash before a line break (nothing: the continuation of a string).
 */
const cssEscapes = (text: string): Decoded | null =>
  decodeWith(text, /\\(?:([0-9a-fA-F]{1,6})(?:\r\n|[ \t\n\r\f])?|(\r\n|[\n\r\f])|([\s\S]))/gu, (m) => (m[1] !== undefined ? scalar(Number.parseInt(m[1], 16)) : m[2] !== undefined ? '' : (m[3] as string)));

/** The named character references a browser decodes to an ASCII character (a letter or a digit has none) or a no-break space. */
const NAMED: Record<string, string> = {
  Tab: '\t', NewLine: '\n', excl: '!', quot: '"', QUOT: '"', num: '#', dollar: '$', percnt: '%', amp: '&', AMP: '&', apos: "'", lpar: '(', rpar: ')', ast: '*', midast: '*', plus: '+', comma: ',', period: '.', sol: '/', colon: ':', semi: ';', lt: '<', LT: '<', equals: '=', gt: '>', GT: '>', quest: '?', commat: '@', lsqb: '[', lbrack: '[', bsol: '\\', rsqb: ']', rbrack: ']', Hat: '^', lowbar: '_', UnderBar: '_', grave: '`', DiacriticalGrave: '`', lcub: '{', lbrace: '{', verbar: '|', vert: '|', VerticalLine: '|', rcub: '}', rbrace: '}', nbsp: '\u00a0', NonBreakingSpace: '\u00a0',
};
/** The legacy names of that list, which a browser also decodes without ";". */
const LEGACY = ['quot', 'QUOT', 'nbsp', 'amp', 'AMP', 'lt', 'LT', 'gt', 'GT'];
/** What HTML reads a numeric reference from 0x80 to 0x9F as (the windows-1252 characters; the five with none stay as they are). */
const C1 = '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178';

/**
 * Character references, one pass, as a browser decodes them: a name and ";", a legacy name without
 * it, or a number of any count of digits (";" optional). A name that stands for a character outside
 * ASCII (other than the no-break space) stays as written.
 */
const characterReferences = (text: string): Decoded | null =>
  decodeWith(text, /&(?:([A-Za-z][A-Za-z0-9]{0,31});|(quot|QUOT|nbsp|amp|AMP|lt|LT|gt|GT)|#([0-9]+);?|#[xX]([0-9a-fA-F]+);?)/g, ([, named, legacy, decimal, hex]) => {
    if (named !== undefined) {
      if (Object.hasOwn(NAMED, named)) return NAMED[named] as string;
      // `&ampx;` is no name: the legacy `&amp` is read and the rest stays text.
      const prefix = LEGACY.find((name) => named.startsWith(name));
      return prefix ? `${NAMED[prefix]}${named.slice(prefix.length)};` : null;
    }
    if (legacy !== undefined) return NAMED[legacy] as string;
    const value = decimal !== undefined ? Number(decimal) : Number.parseInt(hex as string, 16);
    return value >= 0x80 && value <= 0x9f ? (C1[value - 0x80] as string) : scalar(value);
  });

/** The escapes of a JSON string: \" \\ \/ \b \f \n \r \t and \uXXXX (a surrogate pair is two of them). */
const JSON_ESCAPES: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
const jsonEscapes = (text: string): Decoded | null =>
  decodeWith(text, /\\(?:(["\\/bfnrt])|u([0-9a-fA-F]{4}))/g, (m) => (m[1] ? (JSON_ESCAPES[m[1]] as string) : String.fromCharCode(Number.parseInt(m[2] as string, 16))));

/** Percent-encoded bytes, read as UTF-8 (what a URL in the file stands for). */
const percentEncoding = (text: string): Decoded | null => decodeWith(text, /(?:%[0-9a-fA-F]{2})+/g, (m) => Buffer.from(m[0].replaceAll('%', ''), 'hex').toString('utf8'));

export type Decoding = 'CSS escapes' | 'character references' | 'JSON escapes' | 'percent-encoding';
const DECODERS: Record<Decoding, (text: string) => Decoded | null> = { 'CSS escapes': cssEscapes, 'character references': characterReferences, 'JSON escapes': jsonEscapes, 'percent-encoding': percentEncoding };

/**
 * The decodings a reader of a public file applies, outermost first, by the file's extension (the
 * host serves .css, .svg, .json and .html assets, and page shells). Markup can hold CSS (a `<style>`
 * of an authored SVG) and a JSON output can hold markup in its strings; each of them can hold a URL.
 * A file of any other kind is read with all of them.
 */
export function decodingsOf(file: string): Decoding[] {
  if (/\.css$/i.test(file)) return ['CSS escapes', 'percent-encoding'];
  if (/\.(?:html?|svg|xml)$/i.test(file)) return ['character references', 'CSS escapes', 'percent-encoding'];
  if (/\.json$/i.test(file)) return ['JSON escapes', 'character references', 'percent-encoding'];
  return ['JSON escapes', 'character references', 'CSS escapes', 'percent-encoding'];
}

/** One form of a public file: its text as written (`decoded` undefined), or after the decodings named in `decoded`. */
export interface PublicForm {
  text: string;
  decoded?: string;
  /** The index, in the text as written, that an index of this form was decoded from. */
  at(index: number): number;
}

/**
 * Every form of a public file an exposure check must read: the text as written, then the text after
 * each decoding of decodingsOf(file), applied in that order on top of the previous ones (a step
 * that decodes nothing adds no form). A value encoded any other way (base64 in a `data:` URL, a
 * value split over several nodes or tokens) is not seen: GAPS.md.
 */
export function publicForms(file: string, text: string): PublicForm[] {
  const forms: PublicForm[] = [{ text, at: (index) => index }];
  let current: Decoded | null = null;
  const applied: Decoding[] = [];
  for (const decoding of decodingsOf(file)) {
    const next: Decoded | null = DECODERS[decoding](current?.text ?? text);
    if (!next) continue;
    // Indexes are composed back to the text as written.
    const previous: number[] | undefined = current?.origin;
    const origin: number[] = previous ? next.origin.map((index) => previous[index] as number) : next.origin;
    current = { text: next.text, origin };
    applied.push(decoding);
    forms.push({ text: next.text, decoded: applied.join(', then '), at: (index) => origin[index] ?? 0 });
  }
  return forms;
}

/**
 * The exposure findings of one public file in every form a client can receive it (publicForms).
 * `index` is always an index in the text as written; `decoded` names the decodings that showed the
 * finding. One finding per detector: the first form that has it.
 */
export function findExposuresIn(file: string, text: string, ctx: ExposureContext): (Finding & { decoded?: string })[] {
  const findings: (Finding & { decoded?: string })[] = [];
  const seen = new Set<string>();
  for (const form of publicForms(file, text)) {
    for (const finding of findExposures(form.text, ctx)) {
      const key = `${finding.code} ${finding.what}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push({ ...finding, index: form.at(finding.index), ...(form.decoded ? { decoded: form.decoded } : {}) });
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

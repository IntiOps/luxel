// Closed-grammar primitives (CLAUDE.md decision 8): no HTML travels, no
// javascript: (or any non-https) URL, and identifiers are tightly bounded.

// Limits as named constants first: a bundle inlines the ones it uses (the runtime core carries
// only those, Sprint 7), and LIMITS gathers them for everything else.
/** 64 KiB. */
export const MAX_MESSAGE_BYTES = 65_536;
export const MAX_TEXT_LENGTH = 2048;
export const MAX_ZONES = 256;
export const MAX_OPS = 256;
export const MAX_EVENTS = 64;
export const MAX_INPUT_LENGTH = 512;
/** Items of one collection zone (0.4). */
export const MAX_ITEMS = 512;
/** Message templates of one view (0.6): indices 0…255. */
export const MAX_TEXTS = 256;
export const MAX_TEXT_INDEX = 255;
/** Slots of one row template (0.7): texts, inputs, numbers, enumerated attributes, actions. */
export const MAX_ROW_SLOTS = 16;
/** Values of one enumerated attribute slot (0.7): indices 0…7. */
export const MAX_ENUM_VALUES = 8;
export const MAX_ENUM_INDEX = 7;

export const LIMITS = {
  maxMessageBytes: MAX_MESSAGE_BYTES,
  maxTextLength: MAX_TEXT_LENGTH,
  maxTokenLength: 1024,
  maxZones: MAX_ZONES,
  maxOps: MAX_OPS,
  maxEvents: MAX_EVENTS,
  maxFields: 32,
  maxCapabilities: 64,
  maxInputLength: MAX_INPUT_LENGTH,
  maxItems: MAX_ITEMS,
  maxTexts: MAX_TEXTS,
  maxRowSlots: MAX_ROW_SLOTS,
  maxEnumValues: MAX_ENUM_VALUES,
  maxExtensions: 8,
  /**
   * Nesting depth of an extension payload (objects and arrays). Sprint 9 (Gate 2, ADR-044): 12 → 40.
   * A DOM layout costs two levels per element (the node and its children list), so 12 allowed about
   * five nested elements and normal layouts (a table in a panel in a grid) reached it; the layout's
   * own limit (render.dom@1: 16 elements) is now the one that binds, with its own message.
   */
  maxExtensionDepth: 40,
  /** Entries per object or array inside an extension payload. */
  maxExtensionEntries: 256,
} as const;

export const ID = /^[a-z][a-z0-9-]{0,62}$/;
/** 0.7: the attributes typed slots may write (closed lists; never id, name, style, href, src, on*). */
export const NUMBER_ATTRS = ['x', 'y', 'width', 'height', 'x1', 'x2', 'y1', 'y2', 'cx', 'cy', 'r', 'viewBox'] as const;
export const ENUM_ATTRS = ['class', 'data-state'] as const;
/** Fixed text around a number in its attribute: digits, spaces, dots and minus signs. */
export const NUMBER_AFFIX = /^[0-9 .-]{0,32}$/;
export const EVENT_NAME = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9-]*){0,4}$/;
export const FIELD_NAME = /^[a-z][a-zA-Z0-9]{0,31}$/;
export const CAPABILITY_NAME = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9-]*){0,4}$/;
/** An item key of a collection (0.4): lowercase, bounded, no separators an attacker could abuse. */
export const ITEM_KEY = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const EVENT_ID = /^[A-Za-z0-9_-]{16,64}$/;
export const TOKEN = /^[A-Za-z0-9._-]{16,1024}$/;
export const SEMVER = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
/** "<capability>@<major>", the key of a capability extension (e.g. "render.canvas@1"). */
export const EXTENSION_KEY = /^([a-z][a-z0-9]*(?:\.[a-z][a-z0-9-]*){0,4})@([1-9]\d{0,3})$/;
/** Keys inside an extension payload. */
export const EXTENSION_FIELD = /^[a-z][a-zA-Z0-9_-]{0,63}$/;
export const SEMVER_RANGE = /^[\^~]?(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

/** Keys that must never become object properties on the receiving side. */
export const FORBIDDEN_KEYS = /* @__PURE__ */ new Set(['__proto__', 'constructor', 'prototype']);

// What the HTML tokenizer treats as the start of markup: "<" immediately followed by a
// letter (tag), "/" (end tag), "!" (comment, doctype, CDATA) or "?" (bogus comment).
// "5 < 10" or "< saldo" stay plain text.
const TAG_LIKE = /<[a-zA-Z!/?]/;
// C0 controls except \t and \n, DEL, C1 controls, bidi overrides and line/paragraph separators.
// Built from an escaped string: TypeScript 7 emits these escapes inside a regex literal as raw
// characters, and a raw U+2028/U+2029 ends the literal.
// biome-ignore lint/complexity/useRegexLiterals: TypeScript 7 mis-emits these escapes in a literal (see above).
const UNSAFE_CHARS = /* @__PURE__ */ new RegExp('[\\u0000-\\u0008\\u000B-\\u001F\\u007F-\\u009F\\u202A-\\u202E\\u2066-\\u2069\\u2028\\u2029]');
// biome-ignore lint/complexity/useRegexLiterals: TypeScript 7 mis-emits these escapes in a literal (see above).
const CONTROL_OR_SPACE = /* @__PURE__ */ new RegExp('[\\u0000-\\u001F\\u007F\\s\\\\]');
// biome-ignore lint/complexity/useRegexLiterals: TypeScript 7 mis-emits these escapes in a literal (see above).
const INVISIBLE = /* @__PURE__ */ new RegExp('[\\u0000-\\u0020\\u007F-\\u009F]', 'g');

/** Plain text: bounded, no markup, no control or bidi-override characters. */
export function plainTextProblem(value: string, maxLength: number = MAX_TEXT_LENGTH): string | null {
  if (value.length > maxLength) return `longer than ${maxLength} characters`;
  if (TAG_LIKE.test(value)) return 'contains markup';
  if (UNSAFE_CHARS.test(value)) return 'contains control characters';
  return null;
}

/** True when the string starts with a scheme that never travels (also disguised with case or controls). */
export function hasForbiddenScheme(value: string): boolean {
  return /^(javascript|data|vbscript|file|blob):/.test(value.replace(INVISIBLE, '').toLowerCase());
}

/**
 * Links: a same-origin absolute path ("/x", not "//x") or an https: URL. Anything
 * else — javascript:, data:, vbscript:, http:, relative paths — is rejected, also
 * when disguised with case, whitespace, control characters or backslashes.
 */
export function urlProblem(value: string): string | null {
  if (value.length > LIMITS.maxTextLength) return 'URL too long';
  if (hasForbiddenScheme(value)) return 'forbidden URL scheme';
  if (value !== value.trim() || CONTROL_OR_SPACE.test(value)) return 'URL contains whitespace, controls or backslashes';
  if (value.startsWith('/') && !value.startsWith('//')) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'not an absolute path or an https: URL';
  }
  if (url.protocol !== 'https:') return `scheme ${url.protocol} not allowed (only https: or a same-origin path)`;
  if (url.username || url.password) return 'credentials in URL';
  return null;
}

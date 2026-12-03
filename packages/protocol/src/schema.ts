// Closed-grammar schema toolkit. The core validators (validate.ts) and every
// capability extension grammar (ext/*) are written with it, so they share one
// definition of "closed": unknown keys are errors, strings are bounded plain
// text, numbers are safe integers. It knows no message type and no renderer.
import { FORBIDDEN_KEYS, LIMITS, plainTextProblem, urlProblem } from './grammar.js';

export interface ValidationError {
  path: string;
  message: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; errors: ValidationError[] };

export type Check = (value: unknown, path: string, errors: ValidationError[]) => void;

export const fail = (errors: ValidationError[], path: string, message: string): void => {
  errors.push({ path, message });
};

/** A plain JSON object: Object.prototype or (Sprint 7, parseJson) no prototype at all. */
export const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

function hasForbiddenKey(value: Record<string, unknown>): string | undefined {
  return Object.keys(value).find((key) => FORBIDDEN_KEYS.has(key));
}

/* @__NO_SIDE_EFFECTS__ */ export function pattern(regex: RegExp, what: string): Check {
  return (value, path, errors) => {
    if (typeof value !== 'string' || !regex.test(value)) fail(errors, path, `must be ${what}`);
  };
}

/* @__NO_SIDE_EFFECTS__ */ export function literal(expected: string): Check {
  return (value, path, errors) => {
    if (value !== expected) fail(errors, path, `must be "${expected}"`);
  };
}

/* @__NO_SIDE_EFFECTS__ */ export function oneOf(options: readonly string[]): Check {
  return (value, path, errors) => {
    if (typeof value !== 'string' || !options.includes(value)) fail(errors, path, `must be one of ${options.join(', ')}`);
  };
}

/* @__NO_SIDE_EFFECTS__ */ export function text(maxLength: number = LIMITS.maxTextLength): Check {
  return (value, path, errors) => {
    if (typeof value !== 'string') return fail(errors, path, 'must be a string');
    const problem = plainTextProblem(value, maxLength);
    if (problem) fail(errors, path, problem);
  };
}

export const url: Check = (value, path, errors) => {
  if (typeof value !== 'string') return fail(errors, path, 'must be a string');
  const problem = urlProblem(value);
  if (problem) fail(errors, path, problem);
};

/* @__NO_SIDE_EFFECTS__ */ export function integer(min = 0, max = Number.MAX_SAFE_INTEGER): Check {
  return (value, path, errors) => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
      fail(errors, path, `must be an integer in [${min}, ${max}]`);
    }
  };
}

export const boolean: Check = (value, path, errors) => {
  if (typeof value !== 'boolean') fail(errors, path, 'must be a boolean');
};

/* @__NO_SIDE_EFFECTS__ */ export function array(item: Check, { min = 0, max }: { min?: number; max: number }): Check {
  return (value, path, errors) => {
    if (!Array.isArray(value)) return fail(errors, path, 'must be an array');
    if (value.length < min || value.length > max) fail(errors, path, `must have ${min}–${max} items`);
    value.slice(0, max).forEach((entry, index) => {
      item(entry, `${path}[${index}]`, errors);
    });
  };
}

/* @__NO_SIDE_EFFECTS__ */ export function record(key: RegExp, item: Check, max: number): Check {
  return (value, path, errors) => {
    if (!isRecord(value)) return fail(errors, path, 'must be an object');
    const forbidden = hasForbiddenKey(value);
    if (forbidden) return fail(errors, `${path}.${forbidden}`, 'forbidden key');
    const keys = Object.keys(value);
    if (keys.length > max) fail(errors, path, `must have at most ${max} entries`);
    for (const k of keys.slice(0, max)) {
      if (!key.test(k)) fail(errors, `${path}.${k}`, 'invalid key');
      else item(value[k], `${path}.${k}`, errors);
    }
  };
}

export type Shape = Record<string, { check: Check; optional?: boolean }>;
/* @__NO_SIDE_EFFECTS__ */ export function req(check: Check): { check: Check } {
  return { check };
}
/* @__NO_SIDE_EFFECTS__ */ export function opt(check: Check): { check: Check; optional: true } {
  return { check, optional: true };
}

/** An object with exactly these keys (optional ones may be absent). Unknown keys are errors. */
/* @__NO_SIDE_EFFECTS__ */ export function object(shape: Shape, refine?: (value: Record<string, unknown>, path: string, errors: ValidationError[]) => void): Check {
  return (value, path, errors) => {
    if (!isRecord(value)) return fail(errors, path, 'must be an object');
    const forbidden = hasForbiddenKey(value);
    if (forbidden) return fail(errors, `${path}.${forbidden}`, 'forbidden key');
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(shape, key)) fail(errors, `${path}.${key}`, 'unknown field (closed grammar)');
    }
    for (const [key, field] of Object.entries(shape)) {
      if (!Object.hasOwn(value, key)) {
        if (!field.optional) fail(errors, `${path}.${key}`, 'is required');
        continue;
      }
      field.check(value[key], `${path}.${key}`, errors);
    }
    if (refine && errors.length === 0) refine(value, path, errors);
  };
}

/** Runs a check from the root (`$`) and collects every error. */
export function run<T>(check: Check, value: unknown): Result<T> {
  const errors: ValidationError[] = [];
  check(value, '$', errors);
  return errors.length === 0 ? { ok: true, value: value as T } : { ok: false, errors };
}

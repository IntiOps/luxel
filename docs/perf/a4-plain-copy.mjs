// Sprint 12.6, E7 (item 5): THE SECOND COPY, as the A4 hardening takes it, for the memory measurement only.
//
// `plainCopy` and `ANSWER_COPY_BOUNDS` are a JavaScript transcription of packages/gateway/src/support.ts on
// `claude/a4-integrated` at bd6cb24 (review A4r, A4aj). That branch is not merged into this one, so the measurement
// carries its own copy instead of importing it; nothing in packages/ uses this file. On that branch the gateway calls
// `loadedState(viewId, answer)` on every load answer of every adapter (a page, the state read, the after-event load):
// it reads the outer object and takes `plainCopy(zones, true, ANSWER_COPY_BOUNDS)`, and the same for `fill` when
// there is one. `secondCopy` below does exactly those two copies.
//
// The only change from the source: the message of a value that throws while it is read uses `String(failure)`
// instead of @luxel-framework/server's describeThrown (that branch's export, absent here). It is never reached by a
// measurement (the fixture's answers are plain data).
import { types } from 'node:util';
import { LIMITS } from '@luxel-framework/protocol';

const COPY_DEPTH_MAX = 16;
const COPY_VALUES_MAX = 1024;

export class UncopyableValueError extends Error {
  constructor(what) {
    super(`the session cannot be copied for a module: it holds ${what}`);
    this.name = 'UncopyableValueError';
    this.what = what;
  }
}

export function plainCopy(value, freeze, bounds = { depth: COPY_DEPTH_MAX, values: COPY_VALUES_MAX }) {
  let count = 0;
  const ancestors = new Set();
  const copy = (current, depth) => {
    if (current === null || current === undefined) return current;
    const kind = typeof current;
    if (kind === 'string' || kind === 'number' || kind === 'boolean' || kind === 'bigint') return current;
    if (kind !== 'object') throw new UncopyableValueError(`a ${kind}`);
    const object = current;
    if (types.isProxy(object)) throw new UncopyableValueError('a Proxy');
    if (ancestors.has(object)) throw new UncopyableValueError('a cycle');
    count += 1;
    if (depth > bounds.depth || count > bounds.values) throw new UncopyableValueError(`more than ${bounds.depth} levels or ${bounds.values} values`);
    const isArray = Array.isArray(object);
    const prototype = Object.getPrototypeOf(object);
    if (isArray ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) throw new UncopyableValueError('an object that is not a plain object or array');
    ancestors.add(object);
    const out = isArray ? [] : prototype === null ? Object.create(null) : {};
    for (const key of Reflect.ownKeys(object)) {
      if (typeof key === 'symbol') throw new UncopyableValueError('a symbol key');
      const descriptor = Object.getOwnPropertyDescriptor(object, key);
      if (!descriptor) throw new UncopyableValueError('a field that disappeared while it was copied');
      if (isArray && key === 'length') continue;
      if (!('value' in descriptor)) throw new UncopyableValueError(`an accessor (${key})`);
      if (!descriptor.enumerable) throw new UncopyableValueError(`a hidden field (${key})`);
      Object.defineProperty(out, key, { value: copy(descriptor.value, depth + 1), enumerable: true, writable: !freeze, configurable: !freeze });
    }
    if (isArray) out.length = Object.getOwnPropertyDescriptor(object, 'length')?.value;
    ancestors.delete(object);
    return freeze ? Object.freeze(out) : out;
  };
  try {
    return copy(value, 0);
  } catch (failure) {
    if (failure instanceof UncopyableValueError) throw failure;
    throw new UncopyableValueError(`a value that could not be read (${String(failure)})`);
  }
}

export const ANSWER_COPY_BOUNDS = Object.freeze({ depth: 32, values: Math.floor(LIMITS.maxMessageBytes / 2) });

/** What `loadedState` copies of a load answer on claude/a4-integrated: the zones, and the fill data when present. */
export function secondCopy(answer) {
  const zones = plainCopy(answer.zones, true, ANSWER_COPY_BOUNDS);
  return answer.fill === undefined ? { stateVersion: answer.stateVersion, zones } : { stateVersion: answer.stateVersion, zones, fill: plainCopy(answer.fill, true, ANSWER_COPY_BOUNDS) };
}

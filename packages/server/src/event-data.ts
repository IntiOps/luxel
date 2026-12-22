import { isPromise } from 'node:util/types';
// Event output is data shared by authorization, bounds checks, storage and encoding.
export function ownEventValue(source: unknown, key: PropertyKey): unknown {
  if (typeof source !== 'object' || source === null) throw new Error('invalid event output: expected a record');
  const descriptor = Object.getOwnPropertyDescriptor(source, key);
  return descriptor && dataValue(descriptor);
}

function dataValue(descriptor: PropertyDescriptor): unknown {
  if (!Object.hasOwn(descriptor, 'value')) throw new Error('invalid event output: expected an own data property');
  return descriptor.value;
}

export function snapshotEventArray<T>(source: unknown, limit: number, item: (value: unknown) => T): T[] {
  if (!Array.isArray(source)) throw new Error('invalid event output: expected an array');
  const length = ownEventValue(source, 'length');
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0 || length > limit) {
    throw new Error('invalid event output: invalid array length');
  }
  const copy: T[] = [];
  Object.defineProperty(copy, 'toJSON', { value: undefined });
  for (let index = 0; index < length; index += 1) {
    const value = ownEventValue(source, index);
    if (value === undefined) throw new Error('invalid event output: missing array entry');
    Object.defineProperty(copy, index, { value: item(value), enumerable: true, writable: true, configurable: true });
  }
  return copy;
}

/** Copy JSON-shaped data without invoking accessors, iterators, or serialization hooks. */
export function snapshotEventData(source: unknown): unknown {
  // The depth also rejects cycles. Cap expanded size when a graph shares the same children.
  let remaining = 262_144;
  let pending = false;
  const copy = (value: unknown, depth: number): unknown => {
    if (--remaining < 0 || depth > 32) throw new Error('invalid event output: data exceeds snapshot bounds');
    if (value === null || value === undefined || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (Array.isArray(value)) return snapshotEventArray(value, remaining, (entry) => copy(entry, depth + 1));
    if (typeof value !== 'object') throw new Error('invalid event output: expected serializable data');
    // ADR-072: a pending value where none is allowed (a load, an item's fields, inside another value). It is
    // consumed, so its later failure is not an unhandled rejection, and refused once the walk is over (so every
    // other promise of the same data is consumed too).
    if (isPromise(value)) {
      Promise.prototype.then.call(value, undefined, () => undefined);
      pending = true;
      return undefined;
    }
    const record: Record<string, unknown> = Object.create(null);
    for (const key of Object.getOwnPropertyNames(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor?.enumerable) record[key] = copy(dataValue(descriptor), depth + 1);
    }
    return record;
  };
  const data = copy(source, 0);
  if (pending) throw new Error('invalid event output: a pending value is not allowed here');
  return data;
}

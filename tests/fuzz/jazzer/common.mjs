// Sprint 11 (SEC-FUZZ-DIFF, coverage-guided part): shared setup of the Jazzer.js targets. Each target
// exports `fuzz(data)`; it throws only on a broken invariant (a finding), never on input it refuses.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const ROOT = join(import.meta.dirname, '..', '..', '..');
export const LAB = join(ROOT, 'examples', '03-luxel');
export const pkg = (name) => import(join(ROOT, 'packages', name, 'dist', 'src', 'index.js'));
export const labJson = (path) => JSON.parse(readFileSync(join(LAB, path), 'utf8'));

/** A small reader over the fuzzer's bytes. */
export function reader(data) {
  let at = 0;
  const byte = () => (at < data.length ? data[at++] : 0);
  return {
    byte,
    bool: () => (byte() & 1) === 1,
    int: (n) => (n <= 0 ? 0 : ((byte() << 8) | byte()) % n),
    string: (max = 64) => {
      const length = byte() % (max + 1);
      const end = Math.min(data.length, at + length * 2);
      let s = '';
      for (; at + 1 < end; at += 2) s += String.fromCharCode((data[at] << 8) | data[at + 1]);
      return s;
    },
    rest: () => data.subarray(at).toString('utf8'),
    left: () => data.length - at,
  };
}

export class Finding extends Error {}

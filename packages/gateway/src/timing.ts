// Server-time breakdown per page view (Sprint 6, Step 6; ADR-021). OFF unless
// LUXEL_SERVER_TIMING=1. The same tiny collector as the lab's servers
// (examples/shared/server/timing.mjs), shared through the same well-known symbol, so the host's
// spans (token, projection, compress, send) and the lab's (session, query) land in one record per
// request without the framework importing lab code. GET /__luxel_timing dumps and resets.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { IncomingMessage, ServerResponse } from 'node:http';

interface Store {
  started: number;
  spans: Record<string, number>;
  endCalled: number | null;
}
interface Timing {
  enabled: boolean;
  request<T>(res: ServerResponse, fn: () => T): T;
  span<T>(name: string, fn: () => T): T;
  dump(): unknown;
}

const KEY = Symbol.for('luxel.server-timing');
/** Allowlist logging (ADR-065): span names are a closed list; any other is "custom". */
const SPANS = ['session', 'query', 'token', 'projection', 'render', 'compress', 'send', 'custom'] as const;
const spanName = (name: unknown): string => ((SPANS as readonly unknown[]).includes(name) ? (name as string) : 'custom');

function create(): Timing {
  const enabled = process.env['LUXEL_SERVER_TIMING'] === '1';
  const als = new AsyncLocalStorage<Store>();
  let samples: { total: number; spans: Record<string, number> }[] = [];
  const p50 = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length ? (s[Math.ceil(s.length / 2) - 1] as number) : null;
  };
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  return {
    enabled,
    request(res, fn) {
      if (!enabled) return fn();
      const store: Store = { started: performance.now(), spans: {}, endCalled: null };
      const end = res.end.bind(res) as (...args: unknown[]) => ServerResponse;
      (res as { end: (...args: unknown[]) => ServerResponse }).end = (...args: unknown[]) => {
        store.endCalled ??= performance.now();
        return end(...args);
      };
      res.once('finish', () => {
        const finished = performance.now();
        if (store.endCalled !== null) store.spans['send'] = (store.spans['send'] ?? 0) + (finished - store.endCalled);
        samples.push({ total: finished - store.started, spans: store.spans });
      });
      return als.run(store, fn);
    },
    span(name, fn) {
      const store = enabled ? als.getStore() : undefined;
      if (!store) return fn();
      const t0 = performance.now();
      const key = spanName(name);
      const add = () => {
        store.spans[key] = (store.spans[key] ?? 0) + (performance.now() - t0);
      };
      let result: ReturnType<typeof fn>;
      try {
        result = fn();
      } catch (error) {
        add();
        throw error;
      }
      if (result && typeof (result as { then?: unknown }).then === 'function') return (result as unknown as Promise<unknown>).finally(add) as ReturnType<typeof fn>;
      add();
      return result;
    },
    dump() {
      const taken = samples;
      samples = [];
      const names = [...new Set(taken.flatMap((s) => Object.keys(s.spans)))];
      const spans = Object.fromEntries(names.map((n) => [n, { p50: p50(taken.map((s) => s.spans[n] ?? 0)), mean: mean(taken.map((s) => s.spans[n] ?? 0)) }]));
      const remainder = taken.map((s) => s.total - Object.values(s.spans).reduce((a, b) => a + b, 0));
      return { count: taken.length, total: { p50: p50(taken.map((s) => s.total)), mean: mean(taken.map((s) => s.total)) }, spans, remainder: { p50: p50(remainder), mean: mean(remainder) } };
    },
  };
}

export function timing(): Timing {
  const g = globalThis as unknown as Record<symbol, Timing | undefined>;
  g[KEY] ??= create();
  return g[KEY] as Timing;
}

export function handleTimingRequest(req: IncomingMessage, res: ServerResponse): boolean {
  const t = timing();
  if (!t.enabled || (req.url ?? '').split('?')[0] !== '/__luxel_timing') return false;
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(safeDump(t.dump())));
  return true;
}

/** Numbers and closed span names only, whichever collector holds the symbol (the lab's keeps any name). */
function safeDump(dump: unknown): unknown {
  const d = (dump ?? {}) as { count?: unknown; total?: unknown; spans?: unknown; remainder?: unknown };
  const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  const pair = (value: unknown) => ({ p50: num((value as { p50?: unknown } | null)?.p50), mean: num((value as { mean?: unknown } | null)?.mean) });
  const spans = d.spans !== null && typeof d.spans === 'object' ? (d.spans as Record<string, unknown>) : {};
  return { count: num(d.count), total: pair(d.total), spans: Object.fromEntries(SPANS.filter((name) => Object.hasOwn(spans, name)).map((name) => [name, pair(spans[name])])), remainder: pair(d.remainder) };
}

// Token-bucket rate limiting for state-changing requests, with the same
// parameters as the Luxel gateway (30 burst, 10/s per session, or per client
// address without one), so every implementation has the same control.
// In memory, one process.

const CAPACITY = Number(process.env.LUXEL_RATE_CAPACITY ?? 30);
const REFILL_PER_SECOND = Number(process.env.LUXEL_RATE_REFILL ?? 10);

/** @type {Map<string, { tokens: number, updatedAt: number }>} */
const buckets = (/** @type {any} */ (globalThis).__LUXEL_RATE_BUCKETS__ ??= new Map());

const sweep = setInterval(() => {
  const cutoff = Date.now() - (CAPACITY / REFILL_PER_SECOND) * 2000;
  for (const [key, bucket] of buckets) if (bucket.updatedAt < cutoff) buckets.delete(key);
}, 60_000);
sweep.unref();

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {{ id: string } | null} session
 * @returns {{ ok: true } | { ok: false, retryAfterMs: number }}
 */
export function takeToken(req, session) {
  const key = session ? `s:${session.id}` : `a:${req.socket.remoteAddress ?? 'unknown'}`;
  const now = Date.now();
  const bucket = buckets.get(key) ?? { tokens: CAPACITY, updatedAt: now };
  bucket.tokens = Math.min(CAPACITY, bucket.tokens + ((now - bucket.updatedAt) / 1000) * REFILL_PER_SECOND);
  bucket.updatedAt = now;
  buckets.set(key, bucket);
  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    return { ok: true };
  }
  return { ok: false, retryAfterMs: Math.ceil(((1 - bucket.tokens) / REFILL_PER_SECOND) * 1000) };
}

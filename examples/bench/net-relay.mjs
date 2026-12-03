// Sprint 8 (ADR-036, amended before the timing series): a 4G link emulated on the wire, for the
// data-latency targets. Chromium's DevTools emulation holds each response until `latency` ms after
// the request was sent, so server time below the emulated latency is absorbed instead of added (a
// smoke test showed /transactions at 0, 30 and 100 ms of data latency painting at 217, 216 and
// 221 ms). On a real network the round trip and the server's time add up. This relay delays every
// chunk by half the round trip in its direction and limits each direction's throughput, keeping the
// order of bytes; the browser then only throttles the CPU. Same parameters as the 4G series:
// 150 ms round trip, 1.6 Mbit/s down, 750 kbit/s up.
import { connect, createServer } from 'node:net';

export const LINK_4G = { rttMs: 150, downBytesPerSecond: (1.6 * 1024 * 1024) / 8, upBytesPerSecond: (750 * 1024) / 8 };

/**
 * One direction of a connection: in-order delivery after `delayMs`, at most `bytesPerSecond`. One
 * queue drained by one timer: separate timers due in the same millisecond may fire out of order,
 * which would reorder the bytes of a stream.
 */
function lane(target, delayMs, bytesPerSecond) {
  let freeAt = 0;
  const queue = [];
  let timer = null;
  const pump = () => {
    timer = null;
    const now = Date.now();
    while (queue.length && queue[0].at <= now) {
      const { chunk } = queue.shift();
      if (!target.destroyed) target.write(chunk);
    }
    if (queue.length) timer = setTimeout(pump, Math.max(0, queue[0].at - now));
  };
  return (chunk) => {
    const now = Date.now();
    const start = Math.max(now + delayMs, freeAt);
    freeAt = start + (chunk.length / bytesPerSecond) * 1000;
    queue.push({ at: freeAt, chunk });
    if (!timer) timer = setTimeout(pump, Math.max(0, queue[0].at - now));
  };
}

/** Starts a relay on `listen` to 127.0.0.1:`target`; resolves to { close() }. */
export function startRelay(listen, target, link = LINK_4G) {
  const oneWay = link.rttMs / 2;
  const server = createServer((client) => {
    client.setNoDelay(true);
    const upstream = connect(target, '127.0.0.1');
    upstream.setNoDelay(true);
    const up = lane(upstream, oneWay, link.upBytesPerSecond);
    const down = lane(client, oneWay, link.downBytesPerSecond);
    client.on('data', up);
    upstream.on('data', down);
    // A close follows the data still in flight on that lane.
    const later = (fn) => setTimeout(fn, oneWay + 2_000);
    client.on('end', () => later(() => upstream.end()));
    upstream.on('end', () => later(() => client.end()));
    const destroy = () => {
      client.destroy();
      upstream.destroy();
    };
    client.on('error', destroy);
    upstream.on('error', destroy);
  });
  return new Promise((resolve) => server.listen(listen, '127.0.0.1', () => resolve({ close: () => server.close() })));
}

// A counting TCP proxy in front of PostgreSQL (Sprint 7, H-SNAPSHOT; ADR-024). The servers under
// test point their DATABASE_URL at it, so their round trips to the database are counted on the wire,
// the same way for every implementation (Astro bundles its own copy of the shared code, so counting
// inside a process would miss it). A round trip is one message that makes the server answer and
// wait: a simple query ('Q') or the end of an extended-protocol batch ('S', Sync), which is what
// node-postgres sends for each parameterized query. Connection start-up is not counted.
import { createServer, connect } from 'node:net';

/** @param {{ host?: string, port: number }} target */
export function startPgProxy(target) {
  let roundTrips = 0;
  let connections = 0;
  const sockets = new Set();
  const server = createServer((client) => {
    connections += 1;
    const upstream = connect(target.port, target.host ?? '127.0.0.1');
    sockets.add(client);
    sockets.add(upstream);
    let startup = true;
    let pending = Buffer.alloc(0);
    client.on('data', (chunk) => {
      upstream.write(chunk);
      pending = Buffer.concat([pending, chunk]);
      // The start-up message (and an SSL request) has no type byte: a length, then the body.
      while (pending.length >= (startup ? 4 : 5)) {
        if (startup) {
          const length = pending.readInt32BE(0);
          if (pending.length < length) break;
          const code = pending.readInt32BE(4);
          pending = pending.subarray(length);
          // SSLRequest (80877103) is followed by the real start-up message.
          if (code !== 80877103) startup = false;
          continue;
        }
        const type = String.fromCharCode(pending[0]);
        const length = pending.readInt32BE(1);
        if (pending.length < 1 + length) break;
        if (type === 'Q' || type === 'S') roundTrips += 1;
        pending = pending.subarray(1 + length);
      }
    });
    upstream.on('data', (chunk) => client.write(chunk));
    const close = () => {
      client.destroy();
      upstream.destroy();
      sockets.delete(client);
      sockets.delete(upstream);
    };
    client.on('close', close);
    upstream.on('close', close);
    client.on('error', close);
    upstream.on('error', close);
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: /** @type {import('node:net').AddressInfo} */ (server.address()).port,
        roundTrips: () => roundTrips,
        connections: () => connections,
        reset() {
          roundTrips = 0;
        },
        close: () =>
          new Promise((done) => {
            for (const s of sockets) s.destroy();
            server.close(() => done(undefined));
          }),
      }),
    ),
  );
}

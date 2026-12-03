// Ports the OS reports free right now (bound to port 0 on 127.0.0.1, then released), so a test's
// hosts never pick a port in the ephemeral range that an outgoing connection already holds.
import { createServer } from 'node:net';

export async function freePorts(count) {
  const servers = [];
  try {
    for (let i = 0; i < count; i += 1) {
      const server = createServer();
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      servers.push(server);
    }
    return servers.map((s) => s.address().port);
  } finally {
    await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
  }
}

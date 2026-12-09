import { request, Server } from 'node:http';
import { Duplex } from 'node:stream';
import { startHost } from '@luxel-framework/gateway';

// Use Node's HTTP client and server over paired streams so the tests need no listener socket.
export async function startInMemoryHost(t, configPath) {
  let server;
  const listen = t.mock.method(Server.prototype, 'listen', function (_port, callback) {
    server = this;
    callback();
    return this;
  });
  try {
    const host = await startHost(configPath, 0);
    t.after(() => host.close());
  } finally {
    listen.mock.restore();
  }
  return (path, { method = 'GET', headers = {}, remoteAddress } = {}) => new Promise((resolve, reject) => {
    const endpoint = (send) => new Duplex({
      read() {},
      write(chunk, _encoding, done) { send(chunk); done(); },
      final(done) { send(null); done(); },
    });
    const client = endpoint((chunk) => peer.push(chunk));
    const peer = endpoint((chunk) => client.push(chunk));
    peer.remoteAddress = remoteAddress;
    server.emit('connection', peer);
    const req = request({ path, method, headers: { Connection: 'close', ...headers }, createConnection: () => client }, async (res) => {
      try {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') });
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject).end();
  });
}

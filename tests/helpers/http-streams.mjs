import { request } from 'node:http';
import { Duplex } from 'node:stream';

// Use the real host and Node HTTP parser over paired streams, without opening a socket.
export function sendHttp(server, path, { headers = {}, body, method = body === undefined ? 'GET' : 'POST' } = {}) {
  return new Promise((resolve, reject) => {
    const endpoint = (sendChunk) => new Duplex({
      read() {},
      write(chunk, _encoding, done) { sendChunk(chunk); done(); },
      final(done) { sendChunk(null); done(); },
    });
    const client = endpoint((chunk) => peer.push(chunk));
    const peer = endpoint((chunk) => client.push(chunk));
    server.emit('connection', peer);
    const req = request({
      path, method, createConnection: () => client,
      headers: { Host: 'localhost', Connection: 'close', ...headers },
    }, async (res) => {
      try {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString() });
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject).end(body);
  });
}

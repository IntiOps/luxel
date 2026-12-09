import { startHostWithJwksClock } from '../../../packages/gateway/dist/src/host.js';

export const jwksCacheSeconds = 600;

/** Advance the cache past its lifetime without expiring a request's token, session or delivery deadline. */
export function hostsWithJwksClock() {
  const expireByPort = new Map();
  return {
    async start(config, port) {
      let offset = 0;
      const host = await startHostWithJwksClock(config, port, undefined, () => Date.now() + offset);
      expireByPort.set(host.port, () => { offset += jwksCacheSeconds * 1000; });
      return host;
    },
    expire(port) {
      expireByPort.get(port)();
    },
  };
}

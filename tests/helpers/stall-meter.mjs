// How much of an interval this machine spent not running the test: the scheduling slack that was really there.
// A test that asserts "X happened within its bound" on a wall clock fails on a loaded machine when the process, or
// the database it talks to, is held back for longer than the fixed slack the test allows. The meter measures that
// hold-back while the test runs, so the assertion can add what was measured instead of a larger constant:
//
//   const stalls = startStallMeter({ probe: () => client.query('SELECT 1') });
//   const mark = stalls.mark();
//   … the operation …
//   assert.ok(took <= BOUND + SLACK + stalls.since(mark));
//
// On an idle machine `since` is 0 and the bound is the fixed one. Two measures, the larger one counts (a stall of
// the whole machine shows in both; they are never added):
//   - this process: how late a 20 ms timer fires, summed (a busy or descheduled event loop);
//   - the peer (optional `probe`, one round trip): how much longer than usual each round trip takes, summed
//     (a database in a container that is held back). "Usual" is the median of the first 15 round trips.
// Lateness under 10 ms per tick or per round trip is not counted: the fixed slack of the test covers that.
// What it cannot tell apart: a product that itself blocks the event loop is counted as a stall of the machine.
const TICK_MS = 20;
const NOISE_MS = 10;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export function startStallMeter({ probe } = {}) {
  let loop = 0;
  let peer = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    loop += Math.max(0, now - last - TICK_MS - NOISE_MS);
    last = now;
  }, TICK_MS);
  timer.unref();
  let stopped = false;
  let usual = null;
  const first = [];
  const probing = (async () => {
    while (probe && !stopped) {
      const start = performance.now();
      try {
        await probe();
      } catch {
        // A probe that fails measures nothing; the process measure remains.
      }
      const took = performance.now() - start;
      if (usual !== null) peer += Math.max(0, took - usual - NOISE_MS);
      else if (first.push(took) === 15) usual = first.sort((a, b) => a - b)[7];
      await sleep(TICK_MS);
    }
  })();
  return {
    /** A point in time to measure from. */
    mark: () => ({ loop, peer }),
    /** The stall since `mark`, in whole milliseconds. */
    since: (mark) => Math.round(Math.max(loop - mark.loop, peer - mark.peer)),
    async stop() {
      stopped = true;
      clearInterval(timer);
      await probing;
    },
  };
}

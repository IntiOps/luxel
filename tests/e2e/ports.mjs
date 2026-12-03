// Ports for the E2E servers, per Playwright worker (Sprint 6, Step 7): each worker gets its own
// range, so spec files run in parallel without colliding. Offsets are fixed per spec.
const WORKER = Number(process.env.TEST_PARALLEL_INDEX ?? 0);
export const port = (offset) => 9800 + WORKER * 200 + offset;

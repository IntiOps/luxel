// Lab-only helpers for the handlers (not framework code).

/** The PostgreSQL client of the event's transaction (the lab's event store passes a pg client). */
export type Db = Parameters<typeof import('../../shared/server/store/postgres.mjs').accountOps.debit>[0];

/** Same simulated latency as the baselines' endpoints (fair comparison); 0 in the bench. */
export function labLatency(name: 'TRANSFER_LATENCY_MS', fallback: number): Promise<void> {
  const ms = Number(process.env[name] ?? fallback);
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

/**
 * D-mini's words come from one source shared with 05-htmx (examples/shared/device-panel/text.mjs:
 * which template, which arguments). That module is JavaScript, so its arguments are a string[]
 * here, not the per-message tuple the generated types require: this bridge is the one place the
 * argument count is not checked at compile time. It is checked at run time (composeMessage, and
 * the gateway decodes every answer before sending it).
 */
export function shared<M>(ctx: { message: M }, [key, args]: readonly [string, readonly string[]]): ReturnType<M extends (...a: never[]) => infer R ? () => R : never> {
  return (ctx.message as unknown as (key: string, ...args: readonly string[]) => never)(key, ...args);
}

// Runtime module "late" (ADR-072, VSA 0.9.1): reads an answer that arrives in parts, one answer per
// line. The core asks for it only when a response says it has parts (the header `x-luxel-parts`).
// It reads lines; the core's transport decodes and validates each one like any answer (`decode`),
// and the context applies it only while the read that asked for it is still the one in flight
// (ADR-071). The module holds no view state, decides nothing, and does no arithmetic
// (H-NO-CLIENT-COMPUTE: it is scanned like every module a DOM page can load).

/** An answer that may have more after it: the core's `Answer`. */
type Chained<A> = A & { more?: () => Promise<Chained<A>> };

/**
 * The first answer of the body; each answer but the last has `more`, which gives the next one.
 * `parts` is the header's value: how many lines follow the first. Failures are the core's
 * `Failure` (given by the core: modules do not import it), never another error:
 * - `network`: the body ends before a whole line, fails, or is cut by the transport's timeout.
 *   The read failed, and a line cut off is never decoded.
 * - `protocol`: the header is not a count of 1 to 99, or bytes follow the last line. Nothing of
 *   such a response is trusted beyond what was already applied.
 */
export const lines = async <A extends object>(response: Response, parts: string, Failure: new (kind: 'network' | 'protocol', message: string) => Error, decode: (text: string) => A): Promise<Chained<A>> => {
  if (!/^[1-9]\d?$/.test(parts)) throw new Failure('protocol', 'parts');
  const reader = (response.body as ReadableStream<Uint8Array<ArrayBuffer>>).pipeThrough(new TextDecoderStream()).getReader();
  // One entry per line still to come after the one being read (no counter: nothing is computed).
  const left = Array(Number(parts)).fill(0);
  let held = '';
  let first: number | undefined;
  const next = async (): Promise<Chained<A>> => {
    while (!held.includes('\n')) {
      const chunk = await reader.read().catch(() => ({ done: true, value: '' }));
      if (chunk.done) throw new Failure('network', '');
      held = `${held}${chunk.value}`;
    }
    const rest = held.split('\n');
    const line = rest.shift() as string;
    held = rest.join('\n');
    const more = left.pop() === 0;
    // The last line is the end of the body: anything after it is not an answer in parts.
    if (!more && held) throw new Failure('protocol', 'parts');
    const answer: Chained<A> = decode(line);
    // How an operator tells a front that holds whole bodies (ADR-072 decision 14): one User Timing
    // measure per answer, from its first line to its last as this page received them. A duration
    // near zero for an answer whose parts were slow means the body was buffered.
    if (more) answer.more = next;
    else performance.measure('luxel-parts', { start: first as number });
    first ??= performance.now();
    return answer;
  };
  return next();
};

// ADR-073 (VSA 0.10.0): a document whose load left values pending carries this module as a script and, in each
// such view, one hidden button: the generated action zone of the read "the load again". Pressing it once sends
// that read through the path every event uses (the core queues a press made before the view is mounted), and its
// answer, in parts, is read by `lines` above. A page without the button (this module fetched for a person's read)
// presses nothing. No state, no decision, no arithmetic. (Under a test runner there is no document.)
// Amendment 4: the button is given a `name` first (an empty one: the attribute is the mark). It is how the
// document's own style tells a page where this module ran from one where it never did (that page keeps its link
// to the whole answer). The zone's name is reserved, so only that button carries it.
for (const button of globalThis.document?.querySelectorAll<HTMLButtonElement>('[data-zone=luxel-load]') ?? []) {
  button.name = '';
  button.click();
}

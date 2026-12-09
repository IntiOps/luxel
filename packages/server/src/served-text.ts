import { composeMessage, MAX_INPUT_LENGTH, type MessageRef, plainTextProblem, type Result, type TextValue } from '@luxel-framework/protocol';
import { inputTextProblem } from './input-text.js';

const REPLACEMENT = '\ufffd';

export function replaceServedText(onTextReplaced?: () => void): string {
  onTextReplaced?.();
  return REPLACEMENT;
}

/**
 * A stored message as it may be served (P0.3). Served text is never partially stripped: an argument that
 * fails the input rule (markup, controls, length, or a trailing "<") becomes U+FFFD, and a composed text
 * that fails the served-text rule (markup formed across the boundaries, or over the text limit) is
 * replaced whole by U+FFFD. One `onTextReplaced` call per replaced string. A structural error (a missing
 * or unused argument, an unknown message) is returned as it is, for the caller to refuse.
 */
export function screenServedMessage(
  templates: readonly string[] | undefined,
  [index, ...args]: MessageRef,
  onTextReplaced?: () => void,
): { wire: TextValue; composed: Result<string> } {
  const replaceWhole = (): { wire: TextValue; composed: Result<string> } => {
    const replacement = replaceServedText(onTextReplaced);
    return { wire: replacement, composed: { ok: true, value: replacement } };
  };
  // Compose with the arguments the protocol accepts; nothing is logged until the outcome is known.
  const plainArgs = args.map((arg) => (typeof arg === 'string' && plainTextProblem(arg, MAX_INPUT_LENGTH) ? REPLACEMENT : arg));
  const composed = composeMessage(templates, [index, ...plainArgs]);
  if (!composed.ok) {
    const problem = composed.errors[0]?.message;
    // The protocol reports text failures of the composed message with this prefix; a missing argument is structural.
    if (problem?.startsWith('composed message ') && problem !== 'composed message missing argument') return replaceWhole();
    return { wire: [index, ...plainArgs], composed };
  }
  // Markup formed across boundaries was replaced whole above; an argument alone never ends in "<" either.
  const screened = plainArgs.map((arg) => (typeof arg === 'string' && arg !== REPLACEMENT && inputTextProblem(arg) ? REPLACEMENT : arg));
  for (const [i, arg] of screened.entries()) if (arg !== args[i]) onTextReplaced?.();
  const wire: MessageRef = [index, ...screened];
  if (screened.every((arg, i) => arg === plainArgs[i])) return { wire, composed };
  return { wire, composed: composeMessage(templates, wire) };
}

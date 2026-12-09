import { MAX_INPUT_LENGTH, plainTextProblem } from '@luxel-framework/protocol';

/** A trailing '<' in event input could form markup when application code appends text. */
export function inputTextProblem(value: string, maxLength: number = MAX_INPUT_LENGTH): string | null {
  return plainTextProblem(value, Math.min(maxLength, MAX_INPUT_LENGTH)) ?? (value.endsWith('<') ? 'ends with "<"' : null);
}

// Sprint 12.3 (ADR-061 §2): the program of the confined process that evaluates a project's screens.
// The build bundles this file into one script and feeds it, with the screens bundle, to
// `node --permission -` on standard input (screen-confined.ts): that process is given no file to
// read. It answers on standard output, between two copies of a mark only this module holds.
import { evaluateScreens } from './screen-eval.js';

const KEY = Symbol.for('luxel.screens-input');
const holder = globalThis as unknown as Record<symbol, unknown>;
const input = JSON.parse(holder[KEY] as string) as { mark: string; code: string; items: Parameters<typeof evaluateScreens>[1] };
delete holder[KEY];
// Taken before any code of the screens runs.
const write = process.stdout.write.bind(process.stdout);
const answer = (value: unknown) => write(`\n${input.mark}${JSON.stringify(value)}${input.mark}\n`);
evaluateScreens(input.code, input.items).then(answer, (failure: unknown) => answer({ crashed: failure instanceof Error ? failure.message : String(failure) }));

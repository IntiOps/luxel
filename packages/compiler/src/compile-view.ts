// One view: load its module, run its default export, expand and analyze it. The view is
// evaluated twice; if the two results differ (Date.now(), Math.random()…), the build would not
// be deterministic and the view is rejected (LUXEL-E026).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { analyzeView, type ViewParts } from './analyze.js';
import type { ServerContract } from './config.js';
import { type Diagnostic, diagnostic, type Location } from './diagnostics.js';
import { expand, serverOnlyUse } from './ir.js';
import { decodeNode, type ViewRun } from './screen-eval.js';
import { loadModule } from './load.js';
import { guardBuildTime, misuseDiagnostic, ViewMisuse } from './guard.js';

export interface AnalyzedOk {
  ok: true;
  parts: ViewParts;
  diagnostics: Diagnostic[];
  inputs: string[];
}
export type Analyzed = AnalyzedOk | { ok: false; diagnostics: Diagnostic[]; inputs: string[] };

export function exportAt(root: string, file: string): Location {
  try {
    const lines = readFileSync(join(root, file), 'utf8').split('\n');
    const index = lines.findIndex((l) => /^\s*export\s+default\b/.test(l));
    if (index >= 0) return { file, line: index + 1, column: (lines[index] as string).search(/\S/) + 1 };
  } catch {
    // fall through
  }
  return { file, line: 1, column: 1 };
}

export async function compileView(input: {
  root: string;
  file: string;
  viewId: string;
  contract: ServerContract;
  messages?: { network?: string; unexpected?: string };
  /** Sprint 7 (i18n): each fixed text goes through it (to record it, or to translate it). */
  translate?: (text: string, at: Location) => string;
  /** The id of the compiled view, when it is not the file's (a translation: "<view>-<lang>"). */
  as?: string;
  /** Sprint 8: views.<id>.pollMs of luxel.config (the interval of an <Action poll>). */
  pollMs?: number;
  /**
   * Sprint 12.3 (C5): the address a <Link to> of this view is written with, from the app's route
   * table (the target's id between views with id addresses; an absolute path of the table otherwise).
   * Undefined for a target the table cannot address: the build reports it (LUXEL-E059).
   */
  href?: (to: string) => string | undefined;
  /**
   * Sprint 12.3 (ADR-061): the view of a screen file, already loaded under the server-only rule
   * (screen.ts). `view` runs the screen's view function with its accessors; `lower` turns the
   * accessors of the expanded tree into what the analyzer reads.
   */
  screen?: { runs: readonly [ViewRun, ViewRun]; inputs: string[] };
}): Promise<Analyzed> {
  const { root, file, viewId, contract } = input;
  const loaded = input.screen ? { ok: true as const, module: { default: null } as Record<string, unknown>, inputs: input.screen.inputs } : await loadModule(root, join(root, file), { jsx: true });
  if (!loaded.ok) return { ok: false, diagnostics: loaded.diagnostics, inputs: [file] };
  const at = exportAt(root, file);
  const entry = loaded.module['default'];
  if (entry === undefined) {
    return { ok: false, diagnostics: [diagnostic('LUXEL-E018', { file, line: 1, column: 1 }, `${file} has no default export.`, 'export default function View() { return <View title="..." dataClass="internal">…</View>; }')], inputs: loaded.inputs };
  }

  const options = { ...(input.messages ? { messages: input.messages } : {}), ...(input.translate ? { translate: input.translate } : {}), ...(input.pollMs !== undefined ? { pollMs: input.pollMs } : {}), ...(input.href ? { href: input.href } : {}) };
  let turn = 0;
  const run = (): { diagnostics: Diagnostic[]; parts: ViewParts | null } => {
    const diagnostics: Diagnostic[] = [];
    let value: unknown;
    let nodes: ReturnType<typeof expand>;
    if (input.screen) {
      // A screen's view already ran, twice, where its code may run (screen-eval.ts): here is each run's tree.
      const ran = input.screen.runs[turn++ % 2] as ViewRun;
      diagnostics.push(...ran.diagnostics);
      if (ran.misuse) diagnostics.push(misuseDiagnostic(new ViewMisuse(ran.misuse.code, ran.misuse.api), root, file, loaded.inputs, at));
      if (!ran.nodes || diagnostics.some((d) => d.severity === 'error')) return { diagnostics, parts: null };
      const parts = analyzeView(viewId, ran.nodes.map(decodeNode), contract, at, diagnostics, options);
      if (parts && input.as) parts.viewId = input.as;
      return { diagnostics, parts };
    }
    // Sprint 10: network, browser APIs and process.env throw while the view and its helpers run.
    const restore = guardBuildTime();
    try {
      if (typeof entry === 'function') {
        try {
          value = (entry as (props: Record<string, never>) => unknown)({});
        } catch (error) {
          const server = serverOnlyUse(error, at);
          if (error instanceof ViewMisuse) diagnostics.push(misuseDiagnostic(error, root, file, loaded.inputs, at));
          else if (server) diagnostics.push(server);
          else diagnostics.push(diagnostic('LUXEL-E019', at, `The view threw at build time: ${error instanceof Error ? error.message : String(error)}`, 'Views run once, at build time, with static data only. Fix the error in the view function.'));
          return { diagnostics, parts: null };
        }
      } else {
        value = entry;
      }
      if (value instanceof Promise) {
        value.catch(() => {});
        diagnostics.push(diagnostic('LUXEL-E025', at, 'The view is async (its default export returned a Promise).', 'Views are synchronous: the server reads the data in defineLoad (server/events.ts), and the view shows it with bind="…".'));
        return { diagnostics, parts: null };
      }
      try {
        nodes = expand(value, at, { diagnostics, fallback: at });
      } catch (error) {
        if (!(error instanceof ViewMisuse)) throw error;
        diagnostics.push(misuseDiagnostic(error, root, file, loaded.inputs, at));
        return { diagnostics, parts: null };
      }
    } finally {
      restore();
    }
    const parts = analyzeView(viewId, nodes, contract, at, diagnostics, options);
    if (parts && input.as) parts.viewId = input.as;
    return { diagnostics, parts };
  };

  const first = run();
  if (first.diagnostics.some((d) => d.severity === 'error') || !first.parts) return { ok: false, diagnostics: first.diagnostics, inputs: loaded.inputs };
  const second = run();
  // A view that fails only when it runs again (mutable state at build time): its own errors say why.
  const secondErrors = second.diagnostics.filter((d) => d.severity === 'error');
  if (secondErrors.length > 0 || !second.parts) {
    return {
      ok: false,
      diagnostics: [
        ...secondErrors,
        diagnostic('LUXEL-E026', at, 'The view ran without error once and failed when it ran again (mutable state at build time).', 'A view gives the same result every time it runs: keep no counter and no memo in module scope.'),
      ],
      inputs: loaded.inputs,
    };
  }
  const fingerprint = (p: ViewParts | null) => JSON.stringify(p ? { ...p, zoneAt: undefined } : null);
  if (fingerprint(first.parts) !== fingerprint(second.parts)) {
    return {
      ok: false,
      diagnostics: [
        diagnostic('LUXEL-E026', at, 'The view gives a different result each time it runs (time, randomness or mutable state at build time).', 'Remove Date.now(), Math.random(), new Date() and similar from the view: the same input must give the same bytes. A date or time the page shows is the server\'s: send it as a date() field from defineLoad.'),
      ],
      inputs: loaded.inputs,
    };
  }
  return { ok: true, parts: first.parts, diagnostics: first.diagnostics, inputs: loaded.inputs };
}

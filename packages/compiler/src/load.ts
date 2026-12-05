// Loads the TypeScript a project is written in (views, luxel.config.ts, the server contract):
// bundles one entry with esbuild and evaluates the result in this Node process. Build time only:
// this code runs with the build's privileges, like any build script (ADR-010).
//
// Sprint 12.3 (C5 review): what these modules give is compiled into PUBLIC outputs (templates,
// manifests, page titles, the route table, the address in a link). So the module is evaluated the
// way a view function always was: synchronously, under the build-time traps of guard.ts, where the
// environment, the clock, randomness, the network and browser APIs throw. A read of process.env at
// the top of luxel.config.ts, of the contract or of a view file is a located diagnostic
// (LUXEL-E054), not a value in an output. The traps are a guard against mistakes, not a sandbox:
// this code can still read a file or the machine's name through Node's own modules.
//
// Views are compiled with the development JSX runtime of @luxel-framework/ui, so every element carries
// file:line:column. Imports of React (or of hooks) are stopped here with a located diagnostic.
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { compileFunction } from 'node:vm';
import { build, type Message, type Plugin } from 'esbuild';
import { type Diagnostic, diagnostic, type Location } from './diagnostics.js';
import { guardBuildTime, misuseDiagnostic, ViewMisuse } from './guard.js';

/** Packages a view can never use: they exist to run components in the browser. */
const REACT_FAMILY = /^(react|react-dom|preact|solid-js|vue|svelte|next|next-auth|@mui|@emotion|styled-components|@tanstack\/react-[a-z-]+|@tanstack\/query-core|swr|axios|react-router|react-router-dom|@apollo\/client|zustand|redux|@reduxjs\/toolkit|jotai|recoil|react-hook-form|formik|clsx|classnames)(\/.*)?$/;

/** Sprint 10 (H-ERRORS): what to write instead of each family of hooks. */
function hookAdvice(hook: string): string {
  if (/^use(State|Reducer|Ref|Context|SyncExternalStore)$/.test(hook)) return 'State lives on the server: declare it in server/contract.ts, show it with <Text bind="…">, change it with <Action event="…"> handled by defineEvent; for local presentation use onSuccess (clear, focus).';
  if (/^use(Effect|LayoutEffect|InsertionEffect|SWR|Query|InfiniteQuery|Fetch|Transition|DeferredValue)$/.test(hook)) return 'Data is read on the server before the page leaves: defineLoad in server/events.ts, shown with bind="…". Data that changes on the server later: <Action poll> (polling); after an action: the handler\'s answer.';
  if (/^use(Memo|Callback)$/.test(hook)) return 'Derived values (totals, filters, labels) are computed on the server, in defineLoad or defineEvent, and shown with bind="…": the browser computes nothing.';
  if (/^use(Router|Navigate|Pathname|SearchParams|Params|Location)$/.test(hook)) return 'Navigation is the server\'s: return ctx.navigate("<view>") from the handler of an <Action event="…">; a record\'s id travels as param={item.id}.';
  if (/^use(Session|Auth|User)$/.test(hook)) return 'Who may see and do what is declared as policies in server/contract.ts (allow(["role"]), publicEvent()) and checked by the gateway; the session is ctx.session in handlers, never in the view.';
  if (/^use(Form|FormState|FormStatus|ActionState|Optimistic)$/.test(hook)) return 'Forms: <Stack as="form"> with <Field>s and an <Action event="…" status="…">; the server validates in defineEvent and answers with ctx.reject() or the new state.';
  return 'Show server state with <Text bind="..."> and change it with <Action event="..."> handled by defineEvent on the server; for local presentation use onSuccess (clear, focus).';
}
const HOOK = /\buse[A-Z][A-Za-z0-9]*\b/;

export const toPosix = (path: string): string => path.split(sep).join('/');

export interface Loaded {
  ok: true;
  module: Record<string, unknown>;
  /** Project-relative files the bundle read (for `luxel dev`). */
  inputs: string[];
}

export type LoadResult = Loaded | { ok: false; diagnostics: Diagnostic[] };

function locate(root: string, message: Message): Location {
  const loc = message.location;
  if (!loc) return { file: 'luxel.config.ts', line: 1, column: 1 };
  const file = isAbsolute(loc.file) ? toPosix(relative(root, loc.file)) : toPosix(loc.file);
  // esbuild columns are 0-based; diagnostics are 1-based everywhere.
  return { file, line: loc.line, column: loc.column + 1 };
}

/** The statement text of an import that starts before `line` (multi-line imports included). */
function importStatement(root: string, at: Location): string {
  try {
    const lines = readFileSync(resolve(root, at.file), 'utf8').split('\n');
    let start = at.line - 1;
    while (start > 0 && !/^\s*import\b/.test(lines[start] ?? '')) start -= 1;
    return lines.slice(start, at.line).join('\n');
  } catch {
    return '';
  }
}

export function toDiagnostic(root: string, message: Message): Diagnostic {
  const at = locate(root, message);
  const text = message.text;
  const blocked = /^luxel:blocked-import (.+)$/.exec(text);
  if (blocked) {
    const specifier = blocked[1] as string;
    const statement = importStatement(root, at);
    const hook = HOOK.exec(statement)?.[0];
    if (hook) {
      return diagnostic(
        'LUXEL-E003',
        at,
        `"${hook}" is a React hook. Luxel views run once, at build time, and nothing of them runs in the browser: there is no client state or effect to hook into.`,
        hookAdvice(hook),
      );
    }
    return diagnostic(
      'LUXEL-E002',
      at,
      `Import of "${specifier}". React (and any client component library) does not exist in a Luxel page: the browser receives a compiled template and the universal runtime, never app code.`,
      'Import components from "@luxel-framework/ui" (View, Stack, Row, Text, Field, Action, Collection, Status). Your own helper components and data files are fine.',
    );
  }
  const screen = /^luxel:screen-import (.+)$/.exec(text);
  if (screen) {
    return diagnostic(
      'LUXEL-E060',
      at,
      `Import of the screen file ${screen[1]}. A screen file holds server handlers; it is compiled on its own, in a separate process, and is never loaded by a view file or by the configuration.`,
      'Name the screen by its id (<Link to="<view id>">, loginView: "<view id>"), and move anything both files need into a .tsx file of its own.',
    );
  }
  const missingExport = /No matching export in "[^"]*" for import "([^"]+)"/.exec(text);
  if (missingExport && HOOK.test(missingExport[1] as string)) {
    return diagnostic(
      'LUXEL-E003',
      at,
      `"${missingExport[1]}" is a hook, and @luxel-framework/ui has no hooks: a view has no client state or effects.`,
      'Bind server state with <Text bind="...">, send changes with <Action event="..."> (defineEvent on the server), and declare local transitions in onSuccess.',
    );
  }
  if (missingExport || /Could not resolve/.test(text)) {
    return diagnostic(
      'LUXEL-E020',
      at,
      text,
      missingExport ? `@luxel-framework/ui exports View, Stack, Row, Text, Field, Action, Collection and Status. Check the name of "${missingExport[1]}".` : 'Check the path, or install the package. Views may import @luxel-framework/ui, your own files and static data.',
    );
  }
  return diagnostic('LUXEL-E000', at, text, 'Fix the TypeScript/JSX syntax at this position.');
}

/** Stops React-family imports with a located diagnostic (also used for screen files). */
export const guard: Plugin = {
  name: 'luxel-import-guard',
  setup(b) {
    b.onResolve({ filter: REACT_FAMILY }, (args) => ({ errors: [{ text: `luxel:blocked-import ${args.path}` }] }));
  },
};

/**
 * Screen files (src/screens/<id>.screen.tsx, ADR-061) import server modules and are evaluated only in
 * the confined process (screen-confined.ts). This loader evaluates in the build's own process, so it
 * never reads one: by the file's real path, whatever name or link the import used.
 */
const noScreens = (root: string): Plugin => ({
  name: 'luxel-no-screen-files',
  setup(b) {
    // The project's screens, by real path: a screen file that is a link to a file with another name is still a screen.
    const dir = join(root, 'src', 'screens');
    const screens = new Set<string>();
    if (existsSync(dir)) for (const name of readdirSync(dir)) if (name.endsWith('.screen.tsx') && existsSync(join(dir, name))) screens.add(realpathSync(join(dir, name)));
    b.onLoad({ filter: /.*/, namespace: 'file' }, (args) => {
      const real = existsSync(args.path) ? realpathSync(args.path) : args.path;
      return screens.has(real) || /\.screen\.[cm]?[jt]sx?$/.test(real) ? { errors: [{ text: `luxel:screen-import ${basename(real)}` }] } : undefined;
    });
  },
});

/** Node's own modules (node:path, node:fs…) for the bundle; everything else was bundled. */
const nodeRequire = createRequire(import.meta.url);

/** A value of the configuration or the contract that cannot be plain data. */
class NotPlainData extends Error {
  constructor(
    readonly property: string,
    readonly what: string,
  ) {
    super(`${property} is ${what}`);
  }
}

const describe = (value: object): string => {
  let name: unknown;
  try {
    name = (Object.getPrototypeOf(value) as { constructor?: { name?: unknown } } | null)?.constructor?.name;
  } catch {
    name = undefined;
  }
  return typeof name === 'string' && name !== '' && name !== 'Object' ? `an object of the class ${name.slice(0, 40)}` : 'an object with a prototype of its own';
};

/**
 * The configuration (or the contract) as PLAIN DATA: text, numbers, booleans, null, undefined, and
 * lists and plain objects of those. Called under the build-time traps. Every property is read exactly
 * once, here, and only its copied value is kept, so nothing of what the module built stays live: no
 * getter, no Proxy, no object with code behind it can answer later, after the traps are lifted, with
 * something else. What cannot be plain data is refused by name (NotPlainData): a function, a symbol, a
 * bigint, an object of a class or with any prototype of its own (Date, Map, an instance with getters
 * on its prototype). Neither file has a field that holds one: their helpers (text(), allow(),
 * collection()…) return plain objects.
 *   - A Proxy cannot be recognised. It is read through like the object it stands for, once, and the
 *     copy holds only the values it gave: the Proxy itself is not kept.
 *   - Only own enumerable string keys are copied (what JSON would write); the copy has no accessors.
 *   - The same object met twice is copied once (a contract may share a field list); a cycle is closed
 *     on the copy.
 */
function plain(value: unknown, property: string, seen: Map<object, unknown>): unknown {
  if (value === null || value === undefined || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return value;
  if (typeof value === 'function') throw new NotPlainData(property, 'a function');
  if (typeof value !== 'object') throw new NotPlainData(property, `a ${typeof value}`);
  const known = seen.get(value);
  if (known !== undefined) return known;
  if (Array.isArray(value)) {
    // A list is a plain Array: an object of a class that extends Array has code behind it like any other.
    if (Object.getPrototypeOf(value) !== Array.prototype) throw new NotPlainData(property, describe(value));
    // ADR-065 §24 (class C): a list holds its items and nothing else. A field of its own (a `toJSON`, a named
    // property, a symbol) is code or data that the copy would drop without a word: it is refused by name instead,
    // like a function anywhere else in the configuration.
    if (Reflect.ownKeys(value).some((key) => key !== 'length' && !(typeof key === 'string' && /^(?:0|[1-9]\d*)$/.test(key)))) throw new NotPlainData(property, 'a list with a field of its own');
    const copy: unknown[] = [];
    seen.set(value, copy);
    const length = Number(value.length);
    for (let index = 0; index < length; index += 1) copy.push(plain((value as unknown[])[index], `${property}[${index}]`, seen));
    return copy;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  if (proto !== Object.prototype && proto !== null) throw new NotPlainData(property, describe(value));
  const copy: Record<string, unknown> = {};
  seen.set(value, copy);
  for (const key of Object.keys(value)) {
    const inner = plain((value as Record<string, unknown>)[key], property === '' ? key : `${property}.${key}`, seen);
    // defineProperty: a key named "__proto__" is data here like any other, never the copy's prototype.
    Object.defineProperty(copy, key, { value: inner, enumerable: true, writable: true, configurable: true });
  }
  return copy;
}

/**
 * Bundles `entry` (absolute) and evaluates it under the build-time traps. `data`: the default export
 * must be plain data (the configuration, the contract); it is copied by value while the traps are in
 * place (`plain`), and only the copy is returned. `jsx` compiles TSX with @luxel-framework/ui's dev runtime.
 * Determinism: no timestamps, no absolute paths in the bundle (absWorkingDir = project root).
 */
export async function loadModule(root: string, entry: string, options: { jsx: boolean; data?: boolean }): Promise<LoadResult> {
  let code: string;
  let inputs: string[];
  try {
    const result = await build({
      entryPoints: [entry],
      absWorkingDir: root,
      bundle: true,
      write: false,
      metafile: true,
      format: 'cjs',
      platform: 'node',
      target: 'node22',
      logLevel: 'silent',
      legalComments: 'none',
      charset: 'utf8',
      sourcemap: false,
      ...(options.jsx ? { jsx: 'automatic' as const, jsxDev: true, jsxImportSource: '@luxel-framework/ui' } : {}),
      // Keep every import, also unused ones (an unused `import React` is still an error).
      tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true, ...(options.jsx ? { jsx: 'react-jsxdev', jsxImportSource: '@luxel-framework/ui' } : {}) } },
      plugins: options.jsx ? [guard, noScreens(root)] : [noScreens(root)],
    });
    code = result.outputFiles[0]?.text ?? '';
    inputs = Object.keys(result.metafile.inputs)
      .filter((f) => !f.includes('node_modules'))
      .map((f) => toPosix(f))
      .sort();
  } catch (failure) {
    const errors = (failure as { errors?: Message[] }).errors;
    if (!errors) throw failure;
    return { ok: false, diagnostics: errors.map((m) => toDiagnostic(root, m)) };
  }
  // Evaluated synchronously (CommonJS, no await), so the traps are in place for exactly this code and
  // for nothing else that runs in this process. Nothing is written to disk.
  const at = { file: toPosix(relative(root, entry)), line: 1, column: 1 };
  const module: { exports: Record<string, unknown> } = { exports: {} };
  const restore = guardBuildTime();
  try {
    compileFunction(code, ['module', 'exports', 'require'], { filename: `luxel-build:${at.file}` })(module, module.exports, nodeRequire);
    // The configuration and the contract are data: read once, here, into plain objects, so that a
    // getter cannot answer later, outside the traps, with something else.
    if (options.data) module.exports = { default: plain(module.exports['default'], '', new Map()) };
  } catch (failure) {
    if (failure instanceof NotPlainData) {
      const name = failure.property === '' ? 'Its default export' : `"${failure.property}"`;
      return {
        ok: false,
        diagnostics: [
          diagnostic(
            'LUXEL-E024',
            at,
            `${name} in ${at.file} is ${failure.what}. What this file declares is read once, as plain data (text, numbers, booleans, lists and plain objects), and compiled into public outputs: a value with code behind it could answer differently later.`,
            'Write the value as a literal, or compute it into a plain value in this file. Functions, class instances, Date, Map and Set do not belong in the configuration or the contract.',
          ),
        ],
      };
    }
    if (failure instanceof ViewMisuse) return { ok: false, diagnostics: [misuseDiagnostic(failure, root, at.file, inputs, at, options.jsx ? 'view' : 'module')] };
    // Sprint 10: a module that throws while it loads is a diagnostic, not a crash of the compiler.
    const message = failure instanceof Error ? failure.message : String(failure);
    return {
      ok: false,
      diagnostics: [
        options.jsx
          ? diagnostic('LUXEL-E019', at, `The view module threw while loading: ${message}`, 'Views and their imports run once, at build time, in Node: no browser APIs, no network, no top-level side effects.')
          : diagnostic('LUXEL-E024', at, `This module threw while loading: ${message}`, 'luxel.config.ts and server/contract.ts run at build time, from memory: no import.meta.dirname or __dirname, no network, no environment, no clock; use static values.'),
      ],
    };
  } finally {
    restore();
  }
  return { ok: true, module: module.exports, inputs };
}

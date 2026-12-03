// Screen files (ADR-061, DRAFT; Sprint 12.3, D1): `src/screens/<id>.screen.tsx` holds a screen's
// schema, its handlers and its view. The build needs the schema, the policies and the view; it
// must never load what the handlers import (a database pool, a module that reads a secret).
//
// The rule (D1 b), applied to the screen file and to everything it imports, recursively:
//   - loadable at build time, a closed list: @luxel-framework/ui (and its JSX runtimes), @luxel-framework/server/screen,
//     and relative imports that resolve to a .tsx or .json file;
//   - everything else (any other file, every package, every node: module) is SERVER-ONLY: its file
//     is not read. The bundle gets a stand-in whose exports are inert tokens: reading a property of
//     a token gives another token; calling it, constructing it or converting it to a primitive
//     throws ServerOnlyUse, which becomes a located diagnostic.
// Handlers are closures: declaring them captures tokens and runs nothing, and the compiler never
// calls a handler. So a server-only module's bytes cannot run at build time and cannot reach an
// artifact: they are never read.
import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { build, type Message, type Plugin } from 'esbuild';
import { exportAt } from './compile-view.js';
import { type Diagnostic, diagnostic, type Location } from './diagnostics.js';
import { toPosix } from './load.js';
import { evaluateConfined } from './screen-confined.js';
import { decodeScreen, type EvaluatedScreen } from './screen-eval.js';

export type { EvaluatedScreen } from './screen-eval.js';

/**
 * What screen evaluation may read, a closed list (the same rule at resolve time and at load time):
 *   - .tsx and .json files whose REAL path is inside the project's src/ directory;
 *   - the files of @luxel-framework/ui, and the one helpers file of @luxel-framework/server.
 * The server bundle (.luxel/events.mjs) is another build with another rule: it is server code and
 * bundles the project's TypeScript by design (server-types.ts).
 */
/** Packages whose every file the build may load: the view runtime. */
const LOADABLE_PACKAGE = /^@luxel-framework\/ui(\/jsx-runtime|\/jsx-dev-runtime)?$/;
/** One file of @luxel-framework/server: the declaration helpers (no runtime import of its own). */
const SCREEN_HELPERS = '@luxel-framework/server/screen';
const LOADABLE_FILE = /\.(tsx|json)$/;

/** The real file a relative import names, the way TypeScript resolves it (`./x.js` may be `./x.tsx`). */
function resolveRelative(from: string, specifier: string): string | null {
  const base = resolve(from, specifier);
  const candidates = [base, `${base}.tsx`, `${base}.ts`, `${base}.json`, base.replace(/\.jsx?$/, '.tsx'), base.replace(/\.[cm]?js$/, '.ts'), base.replace(/\.mjs$/, '.mts'), join(base, 'index.tsx'), join(base, 'index.ts')];
  // The REAL path decides what kind of file it is: a link named x.tsx to a server module is a server module.
  for (const candidate of candidates) if (existsSync(candidate) && statSync(candidate).isFile()) return realpathSync(candidate);
  return null;
}

/**
 * The resolver rule. `standIns` receives every server-only specifier that was replaced (for the
 * build's record and for tests). A relative import that resolves to nothing is server-only too:
 * the build does not need it, and the server bundle reports it if it is really missing.
 * Other plugins placed before this one may only refuse imports (the React-family guard), never
 * resolve them.
 */
export function serverOnlyPlugin(standIns: Set<string>, projectRoot: string): Plugin {
  return {
    name: 'luxel-server-only',
    setup(b) {
      /** Directories of the loadable packages, once resolved: their own files import each other freely. */
      const trusted = new Set<string>();
      const helpers = new Set<string>();
      const within = (dir: string, root: string) => dir === root || dir.startsWith(`${root}${sep}`);
      const inTrusted = (dir: string) => [...trusted].some((root) => within(dir, root));
      const src = join(realDir(resolve(projectRoot)), 'src');
      /** A project file the build may read: by its real path, inside src/. */
      const loadable = (file: string) => LOADABLE_FILE.test(file) && within(dirname(file), src) && !inNodeModules(file);
      // The stand-in's path is a number, not the module's address: the bundler would read a module
      // format from the address's extension (.mjs), and a stand-in is always CommonJS.
      const labels: string[] = [];
      const standIn = (label: string) => {
        standIns.add(label);
        if (!labels.includes(label)) labels.push(label);
        return { path: String(labels.indexOf(label)), namespace: 'luxel-server-only' };
      };
      b.onResolve({ filter: /.*/ }, async (args) => {
        if (args.kind === 'entry-point' || args.namespace === 'luxel-server-only' || args.pluginData === PASS) return undefined;
        if (LOADABLE_PACKAGE.test(args.path) || args.path === SCREEN_HELPERS) {
          const found = await b.resolve(args.path, { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: PASS });
          if (found.errors.length > 0 || !found.path) return { errors: found.errors };
          // @luxel-framework/ui: the whole package. @luxel-framework/server: that one file only (it imports nothing at run time).
          if (args.path !== SCREEN_HELPERS) trusted.add(packageDir(found.path));
          else helpers.add(realpathSync(found.path));
          return { path: found.path };
        }
        if (args.path.startsWith('./') || args.path.startsWith('../')) {
          // A file of a loadable package importing its own files.
          if (inTrusted(realDir(args.resolveDir))) {
            const file = resolveRelative(args.resolveDir, args.path);
            if (file && inTrusted(dirname(file))) return { path: file };
          }
          const file = resolveRelative(args.resolveDir, args.path);
          if (file && loadable(file)) return { path: file };
          return standIn(file ? toPosix(file) : args.path);
        }
        return standIn(args.path);
      });
      // The same rule again where files are read: whatever path reached this point (a glob import
      // the bundler expanded, another plugin's resolution), a file outside the list is not read.
      b.onLoad({ filter: /.*/, namespace: 'file' }, (args) => {
        const file = existsSync(args.path) ? realpathSync(args.path) : args.path;
        if (loadable(file) || inTrusted(dirname(file)) || helpers.has(file)) return undefined;
        return { errors: [{ text: `luxel-server-only: ${toPosix(args.path)} is not a file the build may read while it compiles screens.` }] };
      });
      // CommonJS on purpose: any import name resolves to a property of the exports object (a token).
      b.onLoad({ filter: /.*/, namespace: 'luxel-server-only' }, (args) => ({
        contents: `module.exports = globalThis[Symbol.for('luxel.stand-in')](${JSON.stringify(labels[Number(args.path)] ?? 'a server module')});`,
        loader: 'js',
      }));
    },
  };
}

const PASS = Object.freeze({ luxel: 'pass' });
const inNodeModules = (file: string) => file.split(sep).includes('node_modules');
const realDir = (dir: string) => (existsSync(dir) ? realpathSync(dir) : dir);
/** The directory of the package a resolved file belongs to (the nearest one holding a package.json). */
function packageDir(file: string): string {
  let dir = dirname(realpathSync(file));
  while (!existsSync(join(dir, 'package.json')) && dirname(dir) !== dir) dir = dirname(dir);
  return dir;
}

export type ScreensLoad = { ok: true; screens: Map<string, EvaluatedScreen>; inputs: string[]; standIns: string[] } | { ok: false; diagnostics: Diagnostic[]; inputs: string[] };

/**
 * Bundles every screen file of the project in ONE bundle, under the resolver rule, and evaluates it
 * once: a screen that imports another one (`route: { loginView: login }`, `ctx.navigate(login)`) gets
 * the same object the compiler reads, with its id. `guard` installs the build-time traps (network,
 * browser APIs, process.env, time) and returns their restore function: the screens' top-level code
 * runs under them, like a view. `toDiagnostic` turns a bundler message into a diagnostic (the
 * caller's React-family and syntax diagnostics).
 *
 * The bundle is CommonJS and is evaluated as a function with its own `module` and `require`:
 *   - every static import, and every `import('…')` or `require('…')` with a literal address, went
 *     through the resolver rule (loadable, or a stand-in);
 *   - `import(…)` is not available to the bundle (`supported: { 'dynamic-import': false }`): the
 *     bundler writes every one as a `require(…)`;
 *   - a `require(…)` left in the bundle (a computed address) calls the `require` given here, which loads
 *     nothing, gives a stand-in and records the attempt (LUXEL-E060 if it happened at build time);
 *   - top-level await does not exist in this format: the bundler refuses it.
 * Verified by tests/security/s12-3-screen-isolation.test.mjs: a computed import() reaches that
 * `require`; an import() or require() of a pattern is refused before any file is read.
 * The bundle is not evaluated here: it runs in a separate Node process with the permission model and
 * nothing allowed (screen-confined.ts), which answers with data. View files and the configuration
 * are still evaluated in the build's process (load.ts, ADR-010).
 */
export async function loadScreens(root: string, viewIds: readonly string[], extraPlugins: Plugin[], toDiagnostic: (message: Message) => Diagnostic): Promise<ScreensLoad> {
  const files = viewIds.map(screenFileOf);
  const at: Location = { file: files[0] ?? 'luxel.config.ts', line: 1, column: 1 };
  const standIns = new Set<string>();
  const entry = viewIds.map((id, index) => `export { default as s${index} } from ${JSON.stringify(`./${screenFileOf(id)}`)};`).join('\n');
  let code: string;
  let inputs: string[];
  try {
    const result = await build({
      stdin: { contents: entry, resolveDir: root, sourcefile: 'luxel-screens-entry.ts', loader: 'ts' },
      absWorkingDir: root,
      bundle: true,
      write: false,
      metafile: true,
      format: 'cjs',
      platform: 'node',
      target: 'node22',
      supported: { 'dynamic-import': false },
      logLevel: 'silent',
      legalComments: 'none',
      charset: 'utf8',
      // No source map leaves the build process (ADR-061 §2).
      sourcemap: false,
      jsx: 'automatic',
      jsxDev: true,
      jsxImportSource: '@luxel-framework/ui',
      tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true, jsx: 'react-jsxdev', jsxImportSource: '@luxel-framework/ui' } },
      plugins: [...extraPlugins, serverOnlyPlugin(standIns, root)],
    });
    code = result.outputFiles[0]?.text ?? '';
    inputs = Object.keys(result.metafile.inputs)
      .filter((f) => !f.includes('node_modules') && !f.startsWith('luxel-server-only:') && f !== 'luxel-screens-entry.ts')
      .map((f) => toPosix(f))
      .sort();
  } catch (failure) {
    const errors = (failure as { errors?: Message[] }).errors;
    if (!errors) throw failure;
    // The load rule's refusals are this rule's diagnostic, not a syntax error.
    return { ok: false, inputs: files, diagnostics: errors.map((m) => (m.text.startsWith('luxel-server-only:') ? diagnostic('LUXEL-E060', at, `${m.text.slice('luxel-server-only: '.length)}`, 'A screen file and what it imports may read .tsx and .json files inside src/ and @luxel-framework/ui. Anything else is server code: import it and use it inside a handler.') : toDiagnostic(m))) };
  }
  const evaluated = await evaluateConfined(code, viewIds.map((id) => ({ id, file: screenFileOf(id), at: exportAt(root, screenFileOf(id)) })));
  if (!evaluated.ok) return { ok: false, inputs, diagnostics: evaluated.diagnostics };
  return { ok: true, screens: new Map(evaluated.screens.map((s) => [s.id, decodeScreen(s)])), inputs, standIns: [...standIns].sort() };
}

/**
 * What each event of a screen declares against what the compiled view really sends (the analyzer's
 * result): the same inputs, no more and no fewer, and a parameter exactly when one is declared.
 * A handler's `input` type comes from the declaration, so the two must be the same thing (LUXEL-E062).
 */
export function checkScreenEvents(screen: EvaluatedScreen, sent: Readonly<Record<string, { fields: readonly { name: string; type?: string }[]; param?: unknown }>>, diagnostics: Diagnostic[]): void {
  const at: Location = { file: screenFileOf(screen.id), line: 1, column: 1 };
  // An input's name is the field's name in the view, where names are unique: so one name, one event.
  // That makes "the action sends exactly its event's declared inputs" also mean "each field carries
  // the kind and bounds its own event declared".
  // Two keys with one name on the wire would be one event for the server (the contract keeps one policy).
  const sentAs = new Map<string, string>();
  for (const event of Object.keys(screen.events)) {
    const wire = screen.wire[event] ?? event;
    const other = sentAs.get(wire);
    if (other !== undefined) diagnostics.push(diagnostic('LUXEL-E062', at, `Events "${other}" and "${event}" have the same name on the wire ("${wire}").`, 'The name on the wire is the key with each capital letter written as a dot and its lowercase ("signOut" is "sign.out"). Rename one of the two keys.'));
    else sentAs.set(wire, event);
  }
  const owner = new Map<string, string>();
  for (const [event, decl] of Object.entries(screen.events)) {
    for (const name of decl.inputs) {
      if (name === 'param') diagnostics.push(diagnostic('LUXEL-E062', at, `Event "${event}" declares an input named "param".`, 'That name is the event parameter\'s (param: ref(…) or local()). Rename the input.'));
      const other = owner.get(name);
      if (other !== undefined) diagnostics.push(diagnostic('LUXEL-E062', at, `Events "${other}" and "${event}" both declare an input named "${name}".`, 'A field has one name in the view and belongs to one event: give the two inputs different names.'));
      else owner.set(name, event);
    }
  }
  for (const [event, decl] of Object.entries(screen.events)) {
    const wire = screen.wire[event] ?? event;
    const compiled = Object.hasOwn(sent, wire) ? sent[wire] : undefined;
    if (!compiled) {
      diagnostics.push(diagnostic('LUXEL-E062', at, `Event "${event}" is declared, but no action of the view sends it.`, `Add <Action event={events.${event}}>…</Action> to the view, or remove the event.`));
      continue;
    }
    const declared = decl.inputs;
    const names = compiled.fields.map((f) => f.name);
    for (const name of declared) if (!names.includes(name)) diagnostics.push(diagnostic('LUXEL-E062', at, `Input "${name}" of event "${event}" is declared, but the action that sends "${event}" does not send it.`, `Put <Field for={events.${event}.inputs.${name}} label="…" /> in the form of that action (or list it in the action's fields), or remove the input.`));
    for (const name of names) if (!declared.includes(name)) diagnostics.push(diagnostic('LUXEL-E062', at, `The action that sends "${event}" also sends "${name}", which the event does not declare.`, `Declare it (inputs: { ${name}: input({…}) }) or move that field out of the action's form.`));
    for (const field of compiled.fields) if (field.type === 'rows') diagnostics.push(diagnostic('LUXEL-E062', at, `Event "${event}" sends the rows of a collection ("${field.name}"): rows inputs are not available in screen files yet.`, 'Keep this view as a .view.tsx with its contract for now (GAPS.md).'));
    if ((compiled.param !== undefined) !== decl.param) {
      diagnostics.push(
        diagnostic(
          'LUXEL-E062',
          at,
          decl.param ? `Event "${event}" declares a parameter, but its action is not inside a collection item (it sends no item key).` : `The action that sends "${event}" is inside a collection item (it sends the item's key), but the event declares no parameter.`,
          decl.param ? 'Remove param from the event, or move the action into the <Collection> item template with param={item.<key>}.' : "Add param: ref('<kind>') (a resource the scope function checks) or param: local() to the event.",
        ),
      );
    }
  }
  // A plural's categories take the same arguments as `other` (the type of ctx.message.<key> comes from it).
  const count = (form: string) => Math.max(-1, ...[...form.matchAll(/\{(\d)\}/g)].map((m) => Number(m[1]))) + 1;
  for (const [key, form] of Object.entries(screen.messages)) {
    if (typeof form === 'string') continue;
    const other = count(form.plural['other'] ?? '');
    for (const [category, text] of Object.entries(form.plural)) if (count(text) > other) diagnostics.push(diagnostic('LUXEL-E062', at, `The "${category}" form of the plural message "${key}" uses more placeholders than its "other" form.`, 'Every form of a plural takes the same arguments: add the placeholder to "other", or remove it here.'));
  }
}

/** The server-only directory of a project's screens (for discovery). */
export const SCREENS_DIR = join('src', 'screens');
export const SCREEN_SUFFIX = '.screen.tsx';
export const screenFileOf = (viewId: string): string => toPosix(join(SCREENS_DIR, `${viewId}${SCREEN_SUFFIX}`));
// Repository rules that a generic linter does not know (CLAUDE.md):
//   - @luxel-framework/protocol is platform-neutral: no node: imports (the client runtime will use it);
//   - decision 9: no localStorage / sessionStorage / indexedDB / Cache Storage in packages;
//   - decision 8: no HTML sinks or dynamic code (innerHTML, outerHTML, insertAdjacentHTML,
//     document.write, eval, new Function) in packages;
//   - decision 10: no requestAnimationFrame loop (any use needs review: on demand only);
//   - Sprint 12.3 (D2): no type escape (`as never`, `as unknown as`, `any`, `@ts-ignore`,
//     `@ts-expect-error`) in an app written as screen files, helpers included: the fixture app and
//     the create-luxel template. This rule parses each file with TypeScript (see escapesOf).
//   - 0.6.0: a test file that calls `fetch(` and also runs a synchronous child (spawnSync, execFileSync, execSync,
//     the synchronous `luxel` or a building `screenApp` / `templateApp` / `classicApp` of tests/helpers) is named in
//     scripts/sync-child-exceptions.txt with the reason it is safe, or awaits its children with
//     tests/helpers/run-child.mjs (see syncChildOf).
// LUXEL_LINT_ROOT: another tree to check (the rule's own test uses it).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { SyntaxKind } from 'typescript/unstable/ast';
import { computeLineStarts, skipTrivia } from 'typescript/unstable/ast/scanner';
import { API } from 'typescript/unstable/sync';

const root = process.env.LUXEL_LINT_ROOT ?? join(import.meta.dirname, '..');

function* files(dir, names = /\.(ts|mts|js|mjs)$/) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.luxel') continue;
      yield* files(full, names);
    } else if (names.test(entry.name)) {
      yield full;
    }
  }
}

const RULES = [
  { scope: 'packages/protocol/src', pattern: /from\s+['"]node:/, message: 'protocol must not import node: modules' },
  {
    scope: 'packages',
    pattern: /\b(localStorage|sessionStorage|indexedDB|caches)\b/,
    message: 'no browser storage (decision 9)',
    // The compiler's build-time traps name these globals to make them throw (Sprint 10, E053).
    allow: /luxel-lint: build-time-trap/,
  },
  { scope: 'packages', pattern: /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/, message: 'no HTML sinks (decision 8)' },
  { scope: 'packages', pattern: /\beval\s*\(|\bnew\s+Function\s*\(/, message: 'no dynamic code' },
  {
    scope: 'packages',
    pattern: /\brequestAnimationFrame\b/,
    message: 'requestAnimationFrame only on demand (decision 10): mark the reviewed call site with "luxel-lint: raf-on-demand"',
    allow: /luxel-lint: raf-on-demand/,
  },
  ...['tests/fixtures/screen-app', 'packages/create-luxel/template'].map((scope) => ({
    scope,
    names: /\.(ts|tsx|mts)$/,
    escapes: true,
    message: 'no type escape in an app written as screen files (criterion D2): as never, as unknown as, any, @ts-ignore, @ts-expect-error',
  })),
];

/**
 * The type escapes of one TSX or TypeScript file, as line numbers. The file is parsed by TypeScript
 * itself (its API over the native compiler), so the rule reads syntax, not text: JSX text and the
 * text of a string or a template literal are never code, a `//` in them is never a comment, and a
 * cast is found wherever an expression can be (across lines, in `${…}`, in a JSX attribute).
 *   - `x as never`, `<never>x`;
 *   - `x as unknown as T` (also `<T><unknown>x`), reported at its first `as`;
 *   - the type `any`, anywhere a type is written;
 *   - `@ts-ignore` and `@ts-expect-error` in any comment.
 */
function escapesOf(sourceFile, text) {
  const lines = new Set();
  const starts = computeLineStarts(text);
  const lineAt = (position) => {
    let line = starts.length;
    while (line > 1 && starts[line - 1] > position) line -= 1;
    return line;
  };
  // What stands between a cast and the cast around it without changing the value's type back:
  // parentheses, `satisfies T` and `!`. `(x as unknown satisfies U)! as T` is still a cast through unknown.
  const TRANSPARENT = new Set([SyntaxKind.ParenthesizedExpression, SyntaxKind.SatisfiesExpression, SyntaxKind.NonNullExpression]);
  const unwrap = (node) => (TRANSPARENT.has(node.kind) ? unwrap(node.expression) : node);
  // The type a cast names, without the parentheses around it (any depth): `as (never)` is `as never`.
  const bareType = (node) => (node.kind === SyntaxKind.ParenthesizedType ? bareType(node.type) : node);
  const castsTo = (node, kind) => isCast(node) && bareType(node.type).kind === kind;
  const isCast = (node) => node.kind === SyntaxKind.AsExpression || node.kind === SyntaxKind.TypeAssertionExpression;
  // Where a cast is written: its `as` (after the expression), or its `<` (the node's own start).
  const castAt = (node) => skipTrivia(text, node.kind === SyntaxKind.AsExpression ? node.expression.end : node.pos);
  // The ranges of the file that are text, not code or comments: there a directive's words are only words.
  const texts = [];
  const TEXT = new Set([SyntaxKind.StringLiteral, SyntaxKind.NoSubstitutionTemplateLiteral, SyntaxKind.TemplateHead, SyntaxKind.TemplateMiddle, SyntaxKind.TemplateTail, SyntaxKind.RegularExpressionLiteral]);
  const visit = (node) => {
    if (node.kind === SyntaxKind.AnyKeyword) lines.add(lineAt(skipTrivia(text, node.pos)));
    // `any` is found as the keyword itself, so `(any)` and `Array<(any)>` need no unwrapping.
    if (castsTo(node, SyntaxKind.NeverKeyword)) lines.add(lineAt(castAt(node)));
    if (isCast(node)) {
      const inner = unwrap(node.expression);
      if (castsTo(inner, SyntaxKind.UnknownKeyword)) lines.add(lineAt(castAt(inner)));
    }
    // JSX text starts where the node starts; a literal starts after the comments before it.
    if (node.kind === SyntaxKind.JsxText) texts.push([node.pos, node.end]);
    else if (TEXT.has(node.kind)) texts.push([skipTrivia(text, node.pos), node.end]);
    node.forEachChild(visit);
  };
  visit(sourceFile);
  // What is neither code that parses nor text is a comment: the only other place these words can be.
  for (const match of text.matchAll(/@ts-ignore|@ts-expect-error/g)) {
    if (!texts.some(([from, to]) => match.index >= from && match.index < to)) lines.add(lineAt(match.index));
  }
  return [...lines].sort((a, b) => a - b);
}

/**
 * 0.6.0: the synchronous child a test file runs, if it also calls `fetch(`; otherwise undefined.
 *
 * Node's fetch keeps its connection to a host, and the host closes an idle one after five seconds. A process that
 * waits in a synchronous child sees none of it, and its next request to that host leaves on the closed connection:
 * "fetch failed: other side closed" on a loaded machine (tests/helpers/run-child.mjs). Whether a file is safe
 * depends on the order of its lines (every child before the first connection, a host closed before the next
 * child…), which no pattern can read: a file with both is looked at once, by a person, and listed with the reason.
 * Comment lines do not count. `screenApp({ build: false })` (and the two template helpers) only copies files.
 */
function syncChildOf(text) {
  const code = text
    .split('\n')
    .filter((line) => !line.trim().startsWith('//') && !line.trim().startsWith('*'))
    .join('\n');
  if (!/\bfetch\s*\(/.test(code)) return undefined;
  const direct = /\b(spawnSync|execFileSync|execSync)\s*\(/.exec(code);
  if (direct) return direct[1];
  // The synchronous helpers, under the names the file gives them.
  for (const [, names] of code.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"][^'"]*helpers\/(?:screen-app|template-app)\.mjs['"]/g)) {
    for (const entry of names.split(',')) {
      const [imported, local = imported] = entry.trim().split(/\s+as\s+/);
      if (!imported || !/^[\w$]+$/.test(local)) continue;
      const call = new RegExp(`(?<![\\w$.])${local.replaceAll('$', '\\$')}\\s*\\(${imported === 'luxel' ? '' : '(?!\\s*\\{\\s*build:\\s*false\\s*\\}\\s*\\))'}`);
      if ((imported === 'luxel' || ['screenApp', 'templateApp', 'classicApp'].includes(imported)) && call.test(code)) return imported === 'luxel' ? 'luxel (synchronous)' : `${imported} (a synchronous build)`;
    }
  }
  return undefined;
}
const SYNC_CHILD_EXCEPTIONS = join('scripts', 'sync-child-exceptions.txt');
const SYNC_CHILD_MESSAGE = `calls fetch( and runs a synchronous child: await the child (tests/helpers/run-child.mjs), or list the file in ${SYNC_CHILD_EXCEPTIONS} with the reason it is safe`;

const problems = [];
let api;
for (const rule of RULES) {
  const found = [...files(join(root, rule.scope), rule.names)].filter((file) => !(rule.scope === 'packages' && file.includes(`${join('packages', 'gateway', 'test')}`)));
  if (rule.escapes) {
    if (found.length === 0) continue;
    // One compiler process for every file of the rule; no tsconfig is read (an inferred project).
    api ??= new API({ cwd: root });
    const snapshot = api.updateSnapshot({ openFiles: found });
    for (const file of found) {
      const sourceFile = snapshot.getDefaultProjectForFile(file)?.program.getSourceFile(file);
      if (!sourceFile) {
        // A file the rule cannot read is not a file without escapes.
        problems.push(`${relative(root, file)}:1: ${rule.message} (the file could not be parsed)`);
        continue;
      }
      for (const line of escapesOf(sourceFile, readFileSync(file, 'utf8'))) problems.push(`${relative(root, file)}:${line}: ${rule.message}`);
    }
    snapshot.dispose();
    continue;
  }
  for (const file of found) {
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, index) => {
        if (line.trim().startsWith('//') || line.trim().startsWith('*')) return;
        if (rule.pattern.test(line) && !rule.allow?.test(line)) problems.push(`${relative(root, file)}:${index + 1}: ${rule.message}`);
      });
  }
}
api?.close();

{
  // The exceptions: `<path> :: <reason>` per line; `#` starts a comment. An entry for a file the rule no longer
  // names (converted, removed, renamed) fails too: the list says what is true now.
  const listed = new Map();
  const exceptions = join(root, SYNC_CHILD_EXCEPTIONS);
  for (const [index, line] of (existsSync(exceptions) ? readFileSync(exceptions, 'utf8') : '').split('\n').entries()) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const [path, reason] = line.split(' :: ').map((part) => part.trim());
    if (!path || !reason) problems.push(`${SYNC_CHILD_EXCEPTIONS}:${index + 1}: an entry is "<path> :: <reason>"`);
    else listed.set(path, index + 1);
  }
  const testFiles = [...files(join(root, 'tests')), ...files(join(root, 'packages')).filter((file) => relative(root, file).split(sep)[2] === 'test')];
  for (const file of testFiles) {
    const path = relative(root, file).split(sep).join('/');
    if (path.split('/').some((part) => part.startsWith('.tmp-') || part === '.results')) continue;
    const child = syncChildOf(readFileSync(file, 'utf8'));
    if (child && !listed.delete(path)) problems.push(`${path}:1: ${SYNC_CHILD_MESSAGE} (found: ${child})`);
    else if (!child && listed.has(path)) {
      problems.push(`${SYNC_CHILD_EXCEPTIONS}:${listed.get(path)}: ${path} no longer calls fetch( with a synchronous child: remove the entry`);
      listed.delete(path);
    }
  }
  for (const [path, line] of listed) problems.push(`${SYNC_CHILD_EXCEPTIONS}:${line}: ${path} is not a test file of this tree: remove the entry`);
}
const RULE_COUNT = RULES.length + 1;

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`lint-rules: ${RULE_COUNT} rules, no problems`);

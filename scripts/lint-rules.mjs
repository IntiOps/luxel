// Repository rules that a generic linter does not know (CLAUDE.md):
//   - @luxel-framework/protocol is platform-neutral: no node: imports (the client runtime will use it);
//   - decision 9: no localStorage / sessionStorage / indexedDB / Cache Storage in packages;
//   - decision 8: no HTML sinks or dynamic code (innerHTML, outerHTML, insertAdjacentHTML,
//     document.write, eval, new Function) in packages;
//   - decision 10: no requestAnimationFrame loop (any use needs review: on demand only);
//   - Sprint 12.3 (D2): no type escape (`as never`, `as unknown as`, `any`, `@ts-ignore`,
//     `@ts-expect-error`) in an app written as screen files, helpers included: the fixture app and
//     the create-luxel template. This rule parses each file with TypeScript (see escapesOf).
// LUXEL_LINT_ROOT: another tree to check (the rule's own test uses it).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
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

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`lint-rules: ${RULES.length} rules, no problems`);

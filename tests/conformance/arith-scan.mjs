// H-NO-CLIENT-COMPUTE, static half (Sprint 7): finds arithmetic in the universal modules a DOM page
// can load, in the code that ships. Each module is bundled exactly as packages/runtime/build.mjs
// bundles it (same entry, tree shaking, the protocol code the core uses), but not minified, so a
// reviewer reads what runs in the browser.
// Arithmetic: a numeric binary operator (+ - * / % ** and compound assignments), ++/--, a unary
// minus or plus on a non-literal, and calls of Math.*. A "+" with a string or template operand is
// concatenation. (Parsed with @babel/parser: TypeScript 7 ships no compiler API.)
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { parse } from '../../examples/node_modules/@babel/parser/lib/index.js';

const ROOT = join(import.meta.dirname, '..', '..');
export const MODULES = { core: 'src/boot.ts', collection: 'src/modules/collection.ts', forms: 'src/modules/forms.ts', numeric: 'src/modules/numeric.ts', dynamic: 'src/modules/dynamic.ts', late: 'src/modules/late.ts' };
const NUMERIC = new Set(['+', '-', '*', '/', '%', '**', '+=', '-=', '*=', '/=', '%=', '**=']);
const isText = (node) => node && (node.type === 'StringLiteral' || node.type === 'TemplateLiteral');

async function bundles() {
  const { build } = createRequire(join(ROOT, 'package.json'))('esbuild');
  const here = join(ROOT, 'packages', 'runtime');
  const out = {};
  for (const [name, entry] of Object.entries(MODULES)) {
    const result = await build({
      entryPoints: [join(here, entry)],
      bundle: true,
      minify: false,
      write: false,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      absWorkingDir: here,
      logLevel: 'silent',
      plugins: [{ name: 'luxel', setup: (b) => b.onResolve({ filter: /^luxel:/ }, (a) => ({ path: a.path, external: true })) }],
    });
    out[name] = result.outputFiles[0].text;
  }
  return out;
}

/** Every arithmetic site of the shipped modules: { module, line, code }. */
export async function scan() {
  return Object.entries(await bundles()).flatMap(([module, text]) => sites(module, text));
}

/** The arithmetic sites of one JavaScript text. */
export function sites(module, text) {
  const found = [];
  {
    const ast = parse(text, { sourceType: 'module' });
    const visit = (node) => {
      if (!node || typeof node.type !== 'string') return;
      let hit = false;
      if ((node.type === 'BinaryExpression' || node.type === 'AssignmentExpression') && NUMERIC.has(node.operator)) {
        hit = !(node.operator.startsWith('+') && (isText(node.left) || isText(node.right)));
      } else if (node.type === 'UpdateExpression') hit = true;
      else if (node.type === 'UnaryExpression' && (node.operator === '-' || node.operator === '+') && node.argument.type !== 'NumericLiteral') hit = true;
      else if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && node.callee.object.type === 'Identifier' && node.callee.object.name === 'Math') hit = true;
      if (hit) found.push({ module, line: node.loc.start.line, code: text.slice(node.start, node.end).replace(/\s+/g, ' ').slice(0, 100) });
      for (const [key, value] of Object.entries(node)) {
        if (key === 'loc' || key === 'start' || key === 'end') continue;
        if (Array.isArray(value)) value.forEach(visit);
        else if (value && typeof value === 'object') visit(value);
      }
    };
    visit(ast.program);
  }
  return found;
}

if (process.argv[1] === import.meta.filename) for (const f of await scan()) console.log(`${f.module}:${f.line}  ${f.code}`);

// Sprint 11 (SEC-READ, ADR-050): a READ event (`effect: 'read'`) has no effect: no event id, no
// idempotency, a read-only connection. `luxel build` refuses a read handler that writes, as far as
// its own text shows it (LUXEL-E055):
//   - it reads `ctx.eventId` (a read has none);
//   - it holds an SQL statement that writes (INSERT, UPDATE … SET, DELETE, MERGE, TRUNCATE, CREATE,
//     DROP, ALTER, GRANT, COPY … FROM);
//   - it calls a store's `write(`.
// The check reads the handler's own source, not the helpers it calls: the read-only connection
// (EventStore `read(…, { readOnly: true })`) is what stops a write a helper makes (ADR-050).
import { type AnyNode, parse } from 'acorn';
import type { Diagnostic } from './diagnostics.js';
import { diagnostic } from './diagnostics.js';

const SQL_WRITE = /\b(INSERT\s+INTO|UPDATE\s+[A-Za-z_"][\w".]*\s+SET|DELETE\s+FROM|MERGE\s+INTO|TRUNCATE\b|CREATE\s+(TABLE|INDEX|SCHEMA|VIEW|SEQUENCE|TYPE|FUNCTION)|DROP\s+(TABLE|INDEX|SCHEMA|VIEW|SEQUENCE|TYPE|FUNCTION)|ALTER\s+(TABLE|INDEX|SCHEMA|VIEW|SEQUENCE|TYPE)|GRANT\s|COPY\s+[\w".]+\s+FROM)/i;

/** The end of the call that starts at `open` (an opening parenthesis), skipping strings and comments. */
function closing(source: string, open: number): number {
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    const c = source[i];
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      for (i += 1; i < source.length && source[i] !== quote; i += 1) if (source[i] === '\\') i += 1;
      continue;
    }
    if (c === '/' && source[i + 1] === '/') {
      i = source.indexOf('\n', i);
      if (i < 0) return source.length;
      continue;
    }
    if (c === '/' && source[i + 1] === '*') {
      i = source.indexOf('*/', i + 2) + 1;
      if (i <= 0) return source.length;
      continue;
    }
    if (c === '(' || c === '{' || c === '[') depth += 1;
    else if (c === ')' || c === '}' || c === ']') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return source.length;
}

const position = (source: string, index: number) => {
  const before = source.slice(0, index).split(/\r\n|[\n\r\u2028\u2029]/);
  return { line: before.length, column: (before.at(-1)?.length ?? 0) + 1 };
};

/** Why a read handler's own text shows a write, or null. One rule for every way a handler is written. */
function readProblem(text: string): string | null {
  return /\bctx\s*\.\s*eventId\b|\beventId\b/.test(text)
    ? 'reads the event id, which a read does not have'
    : SQL_WRITE.test(text)
      ? `holds an SQL statement that writes (${(SQL_WRITE.exec(text)?.[1] ?? '').replace(/\s+/g, ' ').trim()})`
      : /\.\s*write\s*\(/.test(text)
        ? "calls a store's write()"
        : null;
}
const STATIC_READS = /\b(session|userId|roles|scopes?)\b/;

// Keep the positive sign-in detection shared with W004/E057. Surface contracts also require a
// proof that the handler's context and return value cannot carry an indirect sign-in.
const signsIn = (text: string) => /\bsignIn\s*\(|(?:\bsignIn|["']signIn["'])\s*:|\bkind\s*:\s*["']signIn["']/.test(text);

interface EventSource {
  ref: readonly [string, string];
  at: number;
  text: string;
  screen?: true;
}

function* eventSources(source: string, refs: ReadonlyMap<string, readonly [string, string]>, masked = source): Iterable<EventSource> {
  for (const match of masked.matchAll(/(?<![.\w$])defineEvent\s*\(\s*events\.([A-Za-z_$][\w$]*)\s*,/g)) {
    const ref = refs.get(match[1] as string);
    if (!ref) continue;
    const open = match.index + match[0].indexOf('(');
    yield { ref, at: match.index, text: source.slice(match.index + match[0].length, closing(source, open)) };
  }
}

interface Token {
  value: string;
  start: number;
  open?: number;
  close?: number;
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const CONTEXT_DATA = new Set(['session', 'tx', 'lang', 'eventId', 'throttled', 'seen', 'param', 'target']);
const CONTEXT_TEXT = new Set(['message', 'plural']);
const CHANGES_METHODS = new Set(['set', 'item', 'insert', 'remove', 'move', 'sync', 'success', 'navigate', 'signOut', 'version']);

// Names that reach constructors, prototypes, globals or module loaders from checked code.
const DENIED_NAMES = new Set([
  'constructor', 'prototype', '__proto__', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__',
  'Function', 'eval', 'globalThis', 'global', 'self', 'window', 'Reflect', 'Proxy', 'defineProperty', 'defineProperties',
  'setPrototypeOf', 'getPrototypeOf', 'getOwnPropertySymbols', 'getOwnPropertyDescriptor', 'getOwnPropertyDescriptors',
  'getOwnPropertyNames', 'import', 'require', 'createRequire', 'process', 'fromCharCode', 'fromCodePoint', 'arguments', 'with',
]);
const DENIED_MODULES = new Set(['process', 'module', 'vm', 'child_process', 'worker_threads', 'inspector']);
const ASCII_ESCAPE = /\\u\{0*([0-7][0-9a-fA-F])\}|\\u00([0-7][0-9a-fA-F])|\\x([0-7][0-9a-fA-F])/g;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

type LocatedNode = { node: AnyNode; parents: readonly AnyNode[] };

function literalEnvName(node: AnyNode | undefined): boolean {
  return node?.type === 'Literal' && typeof node.value === 'string' && ENV_NAME.test(node.value);
}

/** The lab passes a literal key to a module-local helper. Every reference must be a direct call. */
function literalEnvParameter(key: AnyNode, access: AnyNode, parents: readonly AnyNode[], nodes: readonly LocatedNode[]): boolean {
  if (key.type !== 'Identifier') return false;
  const fn = parents.find((parent) => parent.type === 'FunctionDeclaration' || parent.type === 'FunctionExpression' || parent.type === 'ArrowFunctionExpression');
  if (fn?.type !== 'FunctionDeclaration' || !fn.id || fn.params[0]?.type !== 'Identifier' || fn.params[0].name !== key.name ||
      !fn.params.every((param) => param.type === 'Identifier') || !parents.includes(fn.body) || !nodes.some(({ node, parents }) => node === fn && parents[0]?.type === 'Program')) return false;
  // Only read the parameter in the first statement's initializer, before any statement can change it.
  const first = fn.body.body[0];
  if (first?.type !== 'VariableDeclaration' || first.declarations.length !== 1 || !parents.includes(first.declarations[0] as AnyNode)) return false;
  const init = first.declarations[0]?.init;
  if (init !== access && !(init?.type === 'CallExpression' && init.callee.type === 'Identifier' && init.callee.name === 'Number' &&
      init.arguments.length === 1 && init.arguments[0]?.type === 'LogicalExpression' && init.arguments[0].operator === '??' &&
      init.arguments[0].left === access && init.arguments[0].right.type === 'Identifier')) return false;
  const name = fn.id.name;
  const refs = nodes.filter(({ node }) => node.type === 'Identifier' && node.name === name && node !== fn.id);
  return refs.length > 0 && refs.every(({ node, parents }) => {
    const parent = parents[0];
    return parent?.type === 'CallExpression' && parent.callee === node && literalEnvName(parent.arguments[0]);
  });
}

function readsEnvironment(node: AnyNode, parents: readonly AnyNode[], nodes: readonly LocatedNode[]): boolean {
  const [env, access] = parents;
  if (env?.type !== 'MemberExpression' || env.object !== node || env.computed || env.optional || env.property.type !== 'Identifier' || env.property.name !== 'env' ||
      access?.type !== 'MemberExpression' || access.object !== env || access.optional) return false;
  if (access.computed) {
    if (!literalEnvName(access.property) && !literalEnvParameter(access.property, access, parents, nodes)) return false;
  } else if (access.property.type !== 'Identifier' || !ENV_NAME.test(access.property.name)) return false;

  let target: AnyNode = access;
  for (const parent of parents.slice(2)) {
    switch (parent.type) {
      case 'ObjectPattern':
      case 'ArrayPattern':
      case 'RestElement':
      case 'ChainExpression':
        target = parent;
        continue;
      case 'Property':
        if (parent.key === target) return true;
        target = parent;
        continue;
      case 'AssignmentPattern':
      case 'AssignmentExpression':
      case 'ForInStatement':
      case 'ForOfStatement':
        return parent.left !== target;
      case 'UpdateExpression': return false;
      case 'UnaryExpression': return parent.operator !== 'delete';
      case 'MemberExpression': return parent.object !== target;
      case 'CallExpression':
      case 'NewExpression': return parent.callee !== target;
      case 'TaggedTemplateExpression': return parent.tag !== target;
      default: return true;
    }
  }
  return true;
}

/** Parse the bundle for the deny list so comments, regex literals and UI prose stay inert. */
function moduleProblem(source: string): { word: string; line: number; column: number } | undefined {
  const problem = (word: string, start: number) => ({ word, ...position(source, start) });
  let program: AnyNode;
  try {
    program = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  } catch (error) {
    const { pos } = error as { pos?: number };
    return problem('unrecognized JavaScript syntax', pos ?? 0);
  }
  const nodes: LocatedNode[] = [];
  const visit = (value: unknown, parents: readonly AnyNode[]) => {
    if (Array.isArray(value)) {
      for (const child of value) visit(child, parents);
    } else if (typeof value === 'object' && value !== null && 'type' in value) {
      const node = value as AnyNode;
      nodes.push({ node, parents });
      for (const child of Object.values(node)) visit(child, [node, ...parents]);
    }
  };
  visit(program, []);

  for (const { node, parents } of nodes) {
    const parent = parents[0];
    if (node.type === 'ImportExpression' || node.type === 'MetaProperty' || node.type === 'ImportNamespaceSpecifier') return problem('import', node.start);
    if (node.type === 'ImportDeclaration' && DENIED_MODULES.has(String(node.source.value).replace(/^node:/, ''))) {
      return problem('import', node.start);
    }
    if (node.type === 'Identifier' && DENIED_NAMES.has(node.name)) {
      if (node.name === 'process' && readsEnvironment(node, parents, nodes)) continue;
      return problem(node.name, node.start);
    }
    if (node.type === 'Property' && (node.key.type === 'Identifier' && node.key.name === 'kind' || node.key.type === 'Literal' && node.key.value === 'kind') &&
        node.value.type === 'Literal' && node.value.value === 'event') return problem('kind: event', node.start);
    const name = node.type === 'Literal' ? node.value : node.type === 'TemplateLiteral' && node.expressions.length === 0 ? node.quasis[0]?.value.cooked : undefined;
    if (typeof name === 'string' && DENIED_NAMES.has(name)) {
      const member = parent?.type === 'MemberExpression' && parent.property === node || (parent?.type === 'Property' || parent?.type === 'MethodDefinition' || parent?.type === 'PropertyDefinition') && parent.key === node;
      if (member) return problem(name, node.start);
    }
    if (node.type !== 'Identifier' && node.type !== 'TemplateElement' && !(node.type === 'Literal' && typeof node.value === 'string')) continue;
    for (const match of source.slice(node.start, node.end).matchAll(ASCII_ESCAPE)) {
      const word = parseInt(match[1] ?? match[2] ?? match[3] ?? '0', 16);
      if (word >= 0x20) return problem('ASCII escape', node.start + match.index);
    }
  }
  return undefined;
}

/**
 * RT3b-1r (F3): the source with its comments blanked (same offsets). Strings end at a line end (a JS string
 * cannot span one); a `/` starts a regular expression only after a token that cannot end an expression.
 */
function withoutComments(source: string): string {
  const out = source.split('');
  let previous = '';
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i] as string;
    if (c === '"' || c === "'" || c === '`') {
      for (i += 1; i < source.length && source[i] !== c && (c === '`' || source[i] !== '\n'); i += 1) if (source[i] === '\\') i += 1;
      previous = c;
      continue;
    }
    if (c === '/' && source[i + 1] === '/') {
      for (; i < source.length && source[i] !== '\n'; i += 1) out[i] = ' ';
      continue;
    }
    if (c === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      const last = end < 0 ? source.length : end + 2;
      for (; i < last; i += 1) if (source[i] !== '\n') out[i] = ' ';
      i -= 1;
      continue;
    }
    if (c === '/' && (previous === '' || '(,=:[!&|?{};+-*%<>~^'.includes(previous))) {
      for (i += 1; i < source.length && source[i] !== '/' && source[i] !== '\n'; i += 1) {
        if (source[i] === '\\') {
          i += 1;
        } else if (source[i] === '[') {
          for (i += 1; i < source.length && source[i] !== ']' && source[i] !== '\n'; i += 1) {
            if (source[i] === '\\') i += 1;
          }
        }
      }
      previous = 'a';
      continue;
    }
    if (!/\s/.test(c)) previous = c;
  }
  return out.join('');
}

const DEFINITION_WORDS = /\bdefineEvent\b|\bscreenDefinitions\b|\b__luxelScreens\b|\.\s*define\s*\(|\.\s*event\s*\(/g;
/**
 * RT3b-1r (F3): every definition the proof reads is registered in the direct form. No definition word is in a
 * comment (a commented-out `defineEvent` could stand for one registered through an alias), and every
 * `defineEvent` is the plain named import from @luxel-framework/server or a direct `defineEvent(events.<key>, …)`.
 */
function definitionsDirect(source: string, masked: string): boolean {
  if ((source.match(DEFINITION_WORDS) ?? []).length !== (masked.match(DEFINITION_WORDS) ?? []).length) return false;
  for (const match of masked.matchAll(/^import\s*\{([^}]*)\}\s*from\s*"@luxel-framework\/server";?$/gm)) {
    if ((match[1] ?? '').split(',').some((binding) => /\bas\b/.test(binding))) return false;
  }
  for (const match of masked.matchAll(/\bdefineEvent\b/g)) {
    const at = match.index;
    const line = masked.slice(masked.lastIndexOf('\n', at) + 1, (masked.indexOf('\n', at) + 1 || masked.length + 1) - 1);
    if (/^import\s*\{[^}]*\}\s*from\s*"@luxel-framework\/server";?$/.test(line)) continue;
    if (/\.\s*$/.test(masked.slice(Math.max(0, at - 16), at))) return false;
    if (!/^defineEvent\s*\(\s*events\.[A-Za-z_$][\w$]*\s*,/.test(masked.slice(at))) return false;
  }
  return true;
}

const LINE_TERMINATOR = /[\n\r\u2028\u2029]/;
// Reserved and contextual words: after any of them a `/` may start a regular expression.
const KEYWORDS = new Set([
  'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'enum',
  'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'new', 'null', 'return',
  'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield', 'let', 'static',
  'implements', 'interface', 'package', 'private', 'protected', 'public', 'async', 'of', 'get', 'set',
]);

/** True only when the token surely ends an expression, so a following `/` is a division in JS. */
function endsExpression(tokens: Token[], index: number): boolean {
  const token = tokens[index];
  if (!token) return false;
  const { value } = token;
  if (/^["']/.test(value) || /^\d/.test(value)) return true;
  if (IDENTIFIER.test(value)) {
    // `break label` / `continue label` end a statement: ASI makes the next `/` a regular expression.
    return !KEYWORDS.has(value) && !['break', 'continue'].includes(tokens[index - 1]?.value ?? '');
  }
  if (value === ']') return true;
  if (value === ')') {
    // `if (...) /x/`: the `)` of a control header (or any keyword-led group) starts a statement.
    const before = tokens[(token.open ?? 0) - 1]?.value ?? '';
    return token.open !== undefined && !KEYWORDS.has(before);
  }
  return false;
}

/** Recognize the compiled JavaScript forms used by the proof below. Other forms stay unknown. */
function handlerTokens(source: string): Token[] | undefined {
  const tokens: Token[] = [];
  const groups: number[] = [];
  const lex = /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|[A-Za-z_$][\w$]*|\d+(?:\.\d+)?|=>|\?\.|[{}()[\].,;:=?!+*%<>|&~/\-]/y;
  const regexp = /\/(?:\\[^\n\r\u2028\u2029]|\[(?:\\[^\n\r\u2028\u2029]|[^\]\\\n\r\u2028\u2029])*\]|[^/\\[\n\r\u2028\u2029])+\/[a-z]*/y;
  const interpolation = /\$\{\s*[A-Za-z_$][\w$.]*(?:\([\w$.,\s]*\))?(?:\s*[+\-*/]\s*\d+)?\s*\}/g;
  for (let i = 0; i < source.length;) {
    const start = i;
    lex.lastIndex = i;
    let value = lex.exec(source)?.[0];
    if (!value) return undefined;
    if (value === '/') {
      // Fail closed: JS decides between a regular expression and a division from the grammar
      // (including ASI). Read a regular expression only right after an opener, `=`, `,` or `:`,
      // and a division only after a token that surely ends an expression; refuse anything else.
      const previous = tokens.at(-1);
      if (previous && ['(', '[', '=', ',', ':'].includes(previous.value)) {
        regexp.lastIndex = i;
        value = regexp.exec(source)?.[0];
        if (!value) return undefined;
      } else if (!previous || !endsExpression(tokens, tokens.length - 1)) return undefined;
    }
    i += value.length;
    // A JS string or line comment ends at any line terminator; this lexer would read past it.
    if (/^["'`]/.test(value) && LINE_TERMINATOR.test(value)) return undefined;
    if (value.startsWith('//') && LINE_TERMINATOR.test(value)) return undefined;
    if (/^\s|^\/[/\*]/.test(value)) continue;
    if (value.startsWith('`') && (value.includes('\\') || value.replace(interpolation, '').includes('${'))) return undefined;
    const token: Token = { value, start };
    if (['(', '[', '{'].includes(value)) groups.push(tokens.length);
    if ([')', ']', '}'].includes(value)) {
      const index = groups.pop();
      if (index === undefined) return undefined;
      token.open = index;
      const open = tokens[index];
      if (!open || '([{'.indexOf(open.value) !== ')]}'.indexOf(value)) return undefined;
      open.close = tokens.length;
    }
    tokens.push(token);
  }
  return groups.length ? undefined : tokens;
}

/** A direct, local helper may borrow the context to read data or format text. */
function readsContext(name: string, source: string): boolean {
  if (!IDENTIFIER.test(name) || name.includes('$')) return false;
  const declaration = new RegExp(`^\\s*function ${name}\\((\\w+)[^)]*\\) \\{|^var ${name} = \\((\\w+)\\) => ([^\\n;]+);`, 'gm');
  const matches = [...source.matchAll(declaration)];
  const match = matches[0];
  if (matches.length !== 1 || !match) return false;
  // Refuse aliases, reassignment, shadowing, and passing the helper as a value.
  const withoutDeclaration = source.slice(0, match.index) + source.slice(match.index + match[0].length);
  if (new RegExp(`\\b${name}\\b(?!\\s*\\()|\\bfunction\\s+${name}\\s*\\(`).test(withoutDeclaration)) return false;
  const open = match.index + match[0].length - 1;
  const body = match[3] ?? source.slice(open, closing(source, open) + 1);
  const tokens = handlerTokens(body);
  return !!tokens && safeContextUses(tokens, (match[1] ?? match[2]) as string, () => false, false);
}

const ASSIGNING = new Set(['+', '-', '*', '/', '%', '&', '|', '^', '?', '<', '>', '~']);
/** True when the tokens from `at` hold an assignment operator (`=`, `+=`, `??=`, `>>>=`…), not a comparison. */
function assigns(tokens: Token[], at: number): boolean {
  const value = (i: number) => tokens[i]?.value;
  let k = at;
  while (ASSIGNING.has(value(k) ?? '')) k += 1;
  if (value(k) !== '=' || value(k + 1) === '=') return false;
  const ops = tokens.slice(at, k).map((t) => t.value).join('');
  return ops !== '<' && ops !== '>';
}

/**
 * RT3b-1r: the member chain after a context data member (`ctx.session.userId`, `ctx.tx.query(…)`, `ctx.param`).
 * Only named members not in DENIED_NAMES, calls, and a numeric index; and the chain is never written (no
 * assignment, increment, delete, destructuring target or for-in/of target). Anything else fails closed.
 */
function safeChain(tokens: Token[], start: number): boolean {
  const value = (i: number) => tokens[i]?.value;
  if (value(start - 1) === 'delete' || ['++', '--'].includes(`${value(start - 2)}${value(start - 1)}`) || value(start - 1) === '...') return false;
  let j = start + 1;
  for (;;) {
    const current = value(j);
    if (current === '.' || current === '?.') {
      const next = value(j + 1) ?? '';
      if (IDENTIFIER.test(next)) {
        if (DENIED_NAMES.has(next)) return false;
        j += 2;
        continue;
      }
      if (current === '?.' && (next === '(' || next === '[')) {
        j += 1;
        continue;
      }
      return false;
    }
    if (current === '(') {
      const close = tokens[j]?.close;
      if (close === undefined) return false;
      j = close + 1;
      continue;
    }
    if (current === '[') {
      if (tokens[j]?.close !== j + 2 || !/^\d+$/.test(value(j + 1) ?? '')) return false;
      j += 3;
      continue;
    }
    break;
  }
  if (assigns(tokens, j) || ['++', '--'].includes(`${value(j)}${value(j + 1)}`) || ['of', 'in'].includes(value(j) ?? '')) return false;
  // A destructuring target: an enclosing [ ] or { } followed by an assignment.
  for (let k = start - 1; k >= 0; k -= 1) {
    const token = tokens[k] as Token;
    if (token.close !== undefined && token.close > start && (token.value === '[' || token.value === '{') && assigns(tokens, token.close + 1)) return false;
  }
  return true;
}

function safeContextUses(tokens: Token[], ctx: string, helper: (name: string) => boolean, event: 'expression' | 'block' | false, screen = false): boolean {
  const value = (i: number) => tokens[i]?.value;
  const returns = new Set<number>();
  if (event) {
    if (event === 'expression') returns.add(0);
    for (let i = 0; i < tokens.length; i += 1) {
      // A nested function can leak the context or its changes to an unknown caller.
      if (['function', '=>', 'class'].includes(value(i) ?? '')) return false;
      if (value(i) === '{' && value(i - 1) === ')' && !['if', 'for', 'while', 'switch', 'catch'].includes(value((tokens[i - 1]?.open ?? 0) - 1) ?? '')) return false;
      if (value(i) === 'return') returns.add(i + 1);
    }
  }
  for (const start of returns) {
    let i = start;
    if (value(i) !== ctx) return false;
    while (value(i + 1) === '.') {
      const method = value(i + 2) ?? '';
      const open = tokens[i + 3];
      if ((!CHANGES_METHODS.has(method) && !(i === start && (method === 'reject' || screen && method === 'update'))) || open?.value !== '(' || open.close === undefined) return false;
      i = open.close;
    }
    if (![undefined, ';', '}'].includes(value(i + 1))) return false;
  }
  const indirectTemplate = new RegExp(`\\b(?:${ctx}|eval|arguments)\\b`);
  for (let i = 0; i < tokens.length; i += 1) {
    const current = value(i);
    if (current === 'eval' || current === 'arguments' || current === 'with') return false;
    // The bundle parser has already checked every access to process.env in this body.
    if (current !== undefined && current !== 'process' && IDENTIFIER.test(current) && DENIED_NAMES.has(current)) return false;
    if (current?.startsWith('`') && current.includes('${') && indirectTemplate.test(current)) return false;
    if (current !== ctx || returns.has(i)) continue;
    if (value(i + 1) === '.') {
      const member = value(i + 2) ?? '';
      // Screen messages are a frozen table of formatting functions with no access to the context.
      if (CONTEXT_DATA.has(member) || screen && member === 'message' || CONTEXT_TEXT.has(member) && value(i + 3) === '(') {
        if (!safeChain(tokens, i)) return false;
        continue;
      }
    }
    if (value(i - 1) === '(' && value(i - 3) !== '.' && value(i - 3) !== '?.' && [',', ')'].includes(value(i + 1) ?? '') && helper(value(i - 2) ?? '')) continue;
    return false;
  }
  return true;
}

/** Split a balanced list into its top-level entries. Groups and string contents stay together. */
function entries(tokens: Token[], open: number): [number, number][] {
  const result: [number, number][] = [];
  const close = tokens[open]?.close ?? open;
  let start = open + 1;
  for (let i = start; i < close; i = (tokens[i]?.close ?? i) + 1) {
    if (tokens[i]?.value !== ',') continue;
    result.push([start, i]);
    start = i + 1;
  }
  if (start < close) result.push([start, close]);
  return result;
}

/** Read literal object properties. Computed keys, spreads and duplicates make ownership ambiguous. */
function properties(tokens: Token[], open: number): Map<string, [number, number]> | undefined {
  if (tokens[open]?.value !== '{') return undefined;
  const result = new Map<string, [number, number]>();
  for (const [start, end] of entries(tokens, open)) {
    const key = tokens[start]?.value ?? '';
    // esbuild emits identifier keys or double-quoted keys.
    const name = IDENTIFIER.test(key) ? key : /^"[\w$.-]+"$/.test(key) ? key.slice(1, -1) : undefined;
    if (name === undefined || result.has(name) || tokens[start + 1]?.value !== ':' || start + 2 === end) return undefined;
    result.set(name, [start + 2, end]);
  }
  return result;
}

function importedNames(source: string, path: string, name: string): Set<string> {
  const names = new Set<string>();
  for (const match of source.matchAll(/^import \{([^\n]+)\} from "([^"]+)";$/gm)) {
    if (match[2] !== path) continue;
    for (const binding of match[1]?.split(',') ?? []) {
      const [imported, alias = imported] = binding.trim().split(/\s+as\s+/);
      if (imported === name && alias) names.add(alias);
    }
  }
  return names;
}

/** The generated screen entry names each view's bundled default export (ADR-061). */
function* screenEventSources(source: string): Iterable<EventSource> {
  const registration = /^var __luxelScreens = ([\w$]+)\((\{[^\n]*\})\);$/m.exec(source);
  const exports = /^export \{([^}]+)\};$/m.exec(source)?.[1]?.split(',').map((name) => name.trim());
  if (!registration || !exports?.includes('__luxelScreens') || !importedNames(source, '@luxel-framework/server', 'screenDefinitions').has(registration[1] ?? '')) return;
  const registered = handlerTokens(registration[2] ?? '');
  if (!registered) return;
  const constructors = importedNames(source, '@luxel-framework/server/screen', 'screen');
  const builders = new Set([...source.matchAll(/^var ([\w$]+) = ([\w$]+)\(\{/gm)].filter((match) => constructors.has(match[2] ?? '')).map((match) => match[1]));
  const declarations = [...source.matchAll(/^var ([\w$]+) = ([\w$]+)\.define\(\{/gm)];
  for (const [view, [start, end]] of properties(registered, 0) ?? []) {
    const declaration = registered[start]?.value ?? '';
    if (end !== start + 1 || !IDENTIFIER.test(declaration)) continue;
    const screen = declarations.filter((match) => match[1] === declaration);
    const match = screen[0];
    if (!match || screen.length !== 1 || !builders.has(match[2])) continue;
    const builder = match[2];
    const open = match.index + match[0].length - 1;
    const text = source.slice(open, closing(source, open) + 1);
    const tokens = handlerTokens(text);
    if (!tokens) continue;
    const events = properties(tokens, 0)?.get('events');
    if (!events || tokens[events[0]]?.close !== events[1] - 1) continue;
    for (const [key, [first, end]] of properties(tokens, events[0]) ?? []) {
      if (tokens[first]?.value !== builder || tokens[first + 1]?.value !== '.' || tokens[first + 2]?.value !== 'event' || tokens[first + 3]?.value !== '(' || tokens[first + 3]?.close !== end - 1) continue;
      const handler = entries(tokens, first + 3)[1];
      if (!handler) continue;
      const start = tokens[handler[0]];
      const last = tokens[handler[1] - 1];
      if (!start || !last) continue;
      const at = open + start.start;
      // screen().define converts camelCase keys to dotted wire event names.
      const event = key.replace(/[A-Z]/g, (letter) => `.${letter.toLowerCase()}`);
      yield { ref: [view, event], at, text: source.slice(at, open + last.start + last.value.length), screen: true };
    }
  }
}

export interface SurfaceHandler {
  text: string;
  screen: boolean;
}

/** A proof records the exact inline handler that was checked, for the host to match to its registration. */
export function surfaceHandlers(source: string, refs: ReadonlyMap<string, readonly [string, string]>) {
  const views = new Map<string, Map<string, SurfaceHandler | null>>();
  const helpers = new Map<string, boolean>();
  // RT3b-1r: fail closed for the whole bundle: module-level code that can reach a prototype, the Function
  // constructor or another module, or a definition that is not registered in the direct form, proves nothing.
  const masked = withoutComments(source);
  const problem = moduleProblem(source);
  if (problem || !definitionsDirect(source, masked)) return { views, problem };
  const screens = [...screenEventSources(source)];
  const seen = (list: EventSource[]) => JSON.stringify(list.map(({ ref, at }) => [ref, at]));
  if (seen(screens) !== seen([...screenEventSources(masked)])) return { views, problem };
  for (const { ref: [view, event], text, screen = false } of [...eventSources(source, refs, masked), ...screens]) {
    const events = views.get(view) ?? new Map<string, SurfaceHandler | null>();
    views.set(view, events);
    const candidate = text.trimStart();
    const open = /^(?:async\s+)?\(/.exec(candidate)?.[0].length;
    let approved: SurfaceHandler | null = null;
    if (open && !events.has(event) && !signsIn(candidate)) {
      const end = closing(candidate, open - 1);
      const params = handlerTokens(candidate.slice(open - 1, end + 1));
      let i = 1;
      while (params?.[i] && i < params.length - 1 && params[i]?.value !== ',') i = (params[i]?.close ?? i) + 1;
      const ctx = params?.[i + 1]?.value;
      const arrow = /^\s*=>\s*/.exec(candidate.slice(end + 1));
      if (ctx && /^\w+$/.test(ctx) && params?.[i + 2]?.value === ')' && arrow) {
        const bodyStart = end + 1 + arrow[0].length;
        const expression = candidate[bodyStart] !== '{';
        const body = expression ? candidate.slice(bodyStart) : candidate.slice(bodyStart, closing(candidate, bodyStart) + 1);
        const tokens = handlerTokens(body);
        let handlerEnd = bodyStart + body.length;
        if (expression && tokens) {
          for (let i = 0; i < tokens.length; i = (tokens[i]?.close ?? i) + 1) {
            if (tokens[i]?.value !== ',') continue;
            handlerEnd = bodyStart + (tokens[i]?.start ?? body.length);
            tokens.length = i;
            break;
          }
        }
        if (tokens && safeContextUses(tokens, ctx, (name) => {
          if (!helpers.has(name)) helpers.set(name, readsContext(name, source));
          return helpers.get(name) === true;
        }, expression ? 'expression' : 'block', screen)) approved = { text: candidate.slice(0, handlerEnd).trimEnd(), screen };
      }
    }
    events.set(event, approved);
  }
  return { views, problem };
}

/**
 * `refs`: the generated `events.<key>` → [view, event]; `isRead(view, event)` from the contract.
 * Returns one diagnostic per read handler that writes.
 */
export function checkReadHandlers(file: string, source: string, refs: ReadonlyMap<string, readonly [string, string]>, isRead: (view: string, event: string) => boolean): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const m of source.matchAll(/\bdefineEvent\s*\(\s*events\.([A-Za-z_$][\w$]*)\s*,/g)) {
    const ref = refs.get(m[1] as string);
    if (!ref || !isRead(ref[0], ref[1])) continue;
    const open = (m.index as number) + m[0].indexOf('(');
    const text = source.slice(open, closing(source, open) + 1);
    const at = { file, ...position(source, m.index as number) };
    const why = readProblem(text);
    if (why) {
      out.push(
        diagnostic(
          'LUXEL-E055',
          at,
          `The handler of "${ref[1]}" (view "${ref[0]}") is a read (effect: 'read') and ${why}.`,
          "A read changes nothing: no event id, no idempotency, a read-only connection. If it changes data, make it a write (remove effect: 'read' from its policy in server/contract.ts).",
        ),
      );
    }
  }
  return out;
}

/**
 * Sprint 11 (SEC-STATIC-REVIEW, ADR-049): the load of a STATIC view runs once, at start-up, without a
 * session, and what it returns is shown to everyone. Its context has no session, user, roles or
 * scopes; `luxel build` (and `luxel check` on the bundle) refuses a static load whose own text reads
 * them (LUXEL-E056). At run time the context has no `session` either: reading it throws.
 */
export function checkStaticLoads(file: string, source: string, refs: ReadonlyMap<string, string>, isStatic: (view: string) => boolean): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const m of source.matchAll(/\bdefineLoad\s*\(\s*views\.([A-Za-z_$][\w$]*)\s*,/g)) {
    const view = refs.get(m[1] as string);
    if (!view || !isStatic(view)) continue;
    const open = (m.index as number) + m[0].indexOf('(');
    const text = source.slice(open, closing(source, open) + 1);
    const found = STATIC_READS.exec(text);
    if (found) {
      out.push(
        diagnostic(
          'LUXEL-E056',
          { file, ...position(source, m.index as number) },
          `The load of the static view "${view}" reads "${found[1]}". A static view is filled once, at start-up, for everyone: there is no session, user, role or scope.`,
          'Show only what is the same for everyone, or make the view non-static (drop static: true) to read the session.',
        ),
      );
    }
  }
  return out;
}

/**
 * 0.5.0 (ADR-073 amendment 4): the views whose load declares a pending value, read from the syntax tree of the
 * built bundle. `LUXEL-W006` is printed for these views only.
 *
 * Whether a value is pending is decided when the load runs (`typeof value === 'function'`): no manifest, contract
 * or type the framework writes says it. What can be known without running the app is the shape of the object the
 * load gives to `ctx.snapshot`, and that is what is read here, for `defineLoad(views.x, …)` and for a screen's
 * `load`. A view is named when a value of that object is:
 *   - a function written in place (an arrow, a `function`, a method);
 *   - a name bound to a function: declared in the load, or at the top of the bundle (a function imported from a
 *     TypeScript file of the app is such a binding once bundled), or exported by a JavaScript file of the app that
 *     the bundle imports by a relative path (`read` gives its text; one step, never further);
 *   - a call of a bundled function that returns a function, or a member of an object written in the bundle;
 *   - either side of a `?:`, `||`, `&&` or `??` that is one of the above; or the same inside a nested object, an
 *     object given by name, or an object spread into it.
 * The load itself may be given by name. Not seen, because nothing in the bundle says it: a value produced by any
 * other call or expression, a function of a package, an object built by a
 * helper, a call of a function of another file. For those the host finds the pending value when the page is asked for and logs
 * `luxel.parts` / `part-budget`.
 */
export function pendingLoadViews(source: string, refs: ReadonlyMap<string, string>, read: (specifier: string) => string | undefined = () => undefined): Set<string> {
  const views = new Set<string>();
  let program: AnyNode;
  try {
    program = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  } catch {
    // A bundle that is not JavaScript is not one the host can run: nothing is said about it here.
    return views;
  }
  type Node = AnyNode;
  const each = (root: unknown, visit: (node: Node) => void) => {
    const walk = (value: unknown) => {
      if (Array.isArray(value)) for (const child of value) walk(child);
      else if (typeof value === 'object' && value !== null && 'type' in value) {
        visit(value as Node);
        for (const child of Object.values(value)) walk(child);
      }
    };
    walk(root);
  };
  /** What a name is bound to: a function declaration, or the initial value of a variable. */
  const bindingsIn = (root: unknown) => {
    const found = new Map<string, Node[]>();
    const add = (name: string, node: Node) => found.set(name, [...(found.get(name) ?? []), node]);
    each(root, (node) => {
      if (node.type === 'FunctionDeclaration' && node.id) add(node.id.name, node);
      if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.init) add(node.id.name, node.init);
    });
    return found;
  };
  const top = new Map<string, Node[]>();
  if (program.type === 'Program') {
    for (const statement of program.body) {
      if (statement.type === 'FunctionDeclaration' && statement.id) top.set(statement.id.name, [statement]);
      if (statement.type === 'VariableDeclaration') for (const d of statement.declarations) if (d.id.type === 'Identifier' && d.init) top.set(d.id.name, [d.init]);
    }
  }
  /**
   * A file of the app that the bundle imports by a relative path and does not hold (`../server/x.mjs`): the
   * functions it exports under a name, read one step away. A file that is not JavaScript exports nothing here.
   */
  const exportsOf = new Map<string, Map<string, Node>>();
  const exported = (specifier: string): Map<string, Node> => {
    const known = exportsOf.get(specifier);
    if (known) return known;
    const names = new Map<string, Node>();
    exportsOf.set(specifier, names);
    const text = read(specifier);
    if (text === undefined) return names;
    let module: AnyNode;
    try {
      module = parse(text, { ecmaVersion: 'latest', sourceType: 'module' });
    } catch {
      return names;
    }
    if (module.type !== 'Program') return names;
    const local = new Map<string, Node>();
    const declare = (statement: Node) => {
      if (statement.type === 'FunctionDeclaration' && statement.id) local.set(statement.id.name, statement);
      if (statement.type === 'VariableDeclaration') for (const d of statement.declarations) if (d.id.type === 'Identifier' && d.init) local.set(d.id.name, d.init);
    };
    for (const statement of module.body) declare(statement.type === 'ExportNamedDeclaration' && statement.declaration ? statement.declaration : statement);
    for (const statement of module.body) {
      if (statement.type === 'ExportNamedDeclaration' && statement.declaration) {
        const d = statement.declaration;
        if (d.type === 'FunctionDeclaration' && d.id) names.set(d.id.name, d);
        if (d.type === 'VariableDeclaration') for (const v of d.declarations) if (v.id.type === 'Identifier' && v.init) names.set(v.id.name, v.init);
      } else if (statement.type === 'ExportNamedDeclaration' && !statement.source) {
        for (const spec of statement.specifiers) {
          const to = spec.exported.type === 'Identifier' ? spec.exported.name : String(spec.exported.value);
          const from = spec.local.type === 'Identifier' ? local.get(spec.local.name) : undefined;
          if (from) names.set(to, from);
        }
      } else if (statement.type === 'ExportDefaultDeclaration') {
        const d = statement.declaration;
        names.set('default', d.type === 'Identifier' ? (local.get(d.name) ?? d) : d);
      }
    }
    return names;
  };
  const imports = new Map<string, { from: string; name: string }>();
  if (program.type === 'Program') {
    for (const statement of program.body) {
      if (statement.type !== 'ImportDeclaration' || typeof statement.source.value !== 'string' || !statement.source.value.startsWith('.')) continue;
      for (const spec of statement.specifiers) {
        if (spec.type === 'ImportSpecifier') imports.set(spec.local.name, { from: statement.source.value, name: spec.imported.type === 'Identifier' ? spec.imported.name : String(spec.imported.value) });
        if (spec.type === 'ImportDefaultSpecifier') imports.set(spec.local.name, { from: statement.source.value, name: 'default' });
      }
    }
  }
  /**
   * The one thing a name stands for inside `scope` (the load), else at the top of the bundle, else a function a
   * file of the app exports; undefined when it is not one.
   */
  const bound = (name: string, scope: Map<string, Node[]>): Node | undefined => {
    const candidates = scope.get(name) ?? top.get(name);
    if (candidates) return candidates.length === 1 ? candidates[0] : undefined;
    const origin = imports.get(name);
    const found = origin ? exported(origin.from).get(origin.name) : undefined;
    // Only a function written there: a name of another file is not followed further.
    return found && (found.type === 'ArrowFunctionExpression' || found.type === 'FunctionExpression' || found.type === 'FunctionDeclaration') ? found : undefined;
  };
  const isFunction = (node: Node | undefined): boolean => node?.type === 'ArrowFunctionExpression' || node?.type === 'FunctionExpression' || node?.type === 'FunctionDeclaration';
  /** A name followed through `var a = b` to what it is bound to. */
  const follow = (node: Node | undefined, scope: Map<string, Node[]>, seen = new Set<string>()): Node | undefined => {
    if (node?.type !== 'Identifier') return node;
    if (seen.has(node.name)) return undefined;
    seen.add(node.name);
    return follow(bound(node.name, scope), scope, seen);
  };
  const propertyNamed = (object: Node | undefined, name: string): Node | undefined => {
    if (object?.type !== 'ObjectExpression') return undefined;
    for (const property of object.properties) {
      if (property.type !== 'Property' || property.computed) continue;
      const key = property.key.type === 'Identifier' ? property.key.name : property.key.type === 'Literal' ? String(property.key.value) : undefined;
      if (key === name) return property.value;
    }
    return undefined;
  };
  const memberName = (node: Node | undefined): string | undefined => (node?.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier' ? node.property.name : undefined);

  /** A function whose every result is a function written in place. */
  const returnsFunction = (fn: Node): boolean => {
    if (fn.type !== 'ArrowFunctionExpression' && fn.type !== 'FunctionExpression' && fn.type !== 'FunctionDeclaration') return false;
    if (fn.body.type !== 'BlockStatement') return isFunction(fn.body);
    const results: Node[] = [];
    const walk = (value: unknown) => {
      if (Array.isArray(value)) for (const child of value) walk(child);
      else if (typeof value === 'object' && value !== null && 'type' in value) {
        const node = value as Node;
        if (node !== fn.body && isFunction(node)) return;
        if (node.type === 'ReturnStatement') results.push(node);
        for (const child of Object.values(node)) walk(child);
      }
    };
    walk(fn.body);
    return results.length > 0 && results.every((r) => r.type === 'ReturnStatement' && isFunction(r.argument ?? undefined));
  };
  /** Whether a value of the snapshot may be a function when the load runs. */
  const pends = (value: Node | undefined, scope: Map<string, Node[]>, depth = 0): boolean => {
    if (!value || depth > 8) return false;
    if (isFunction(value)) return true;
    switch (value.type) {
      case 'Identifier':
        return pends(follow(value, scope), scope, depth + 1);
      case 'ConditionalExpression':
        return pends(value.consequent, scope, depth + 1) || pends(value.alternate, scope, depth + 1);
      case 'LogicalExpression':
        return pends(value.left, scope, depth + 1) || pends(value.right, scope, depth + 1);
      case 'CallExpression': {
        const callee = follow(value.callee, scope);
        return callee !== undefined && returnsFunction(callee);
      }
      case 'MemberExpression': {
        // `sources.total`, where `sources` is an object written in the bundle.
        const name = memberName(value);
        return name !== undefined && pends(propertyNamed(follow(value.object, scope), name), scope, depth + 1);
      }
      case 'ObjectExpression':
        return value.properties.some((property) => pends(property.type === 'SpreadElement' ? property.argument : property.value, scope, depth + 1));
      default:
        return false;
    }
  };
  /** A load: the function, in place or by name; pending when a `snapshot` it calls is given such a value. */
  const loadPends = (handler: Node | undefined): boolean => {
    const fn = follow(handler, new Map());
    if (!fn || !isFunction(fn)) return false;
    const scope = bindingsIn(fn);
    let found = false;
    each(fn, (node) => {
      if (found || node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression' || node.callee.computed) return;
      if (node.callee.property.type !== 'Identifier' || node.callee.property.name !== 'snapshot') return;
      found = pends(node.arguments[1], scope);
    });
    return found;
  };
  // defineLoad(views.<key>, <load>)
  each(program, (node) => {
    if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier' || node.callee.name !== 'defineLoad') return;
    const [target, handler] = node.arguments;
    if (target?.type !== 'MemberExpression' || target.object.type !== 'Identifier' || target.object.name !== 'views') return;
    const view = refs.get(memberName(target) ?? '');
    if (view && loadPends(handler)) views.add(view);
  });
  // Screens (ADR-061): `var __luxelScreens = screenDefinitions({ "<view>": <declaration> })`, each declaration
  // `<builder>.define({ load: <builder>.load(<policy>, <load>) })`. Only the registration the generated entry writes.
  const screens = importedNames(source, '@luxel-framework/server', 'screenDefinitions');
  const registration = top.get('__luxelScreens')?.[0];
  if (registration?.type === 'CallExpression' && registration.callee.type === 'Identifier' && screens.has(registration.callee.name)) {
    const table = registration.arguments[0];
    for (const entry of table?.type === 'ObjectExpression' ? table.properties : []) {
      if (entry.type !== 'Property' || entry.computed || entry.value.type !== 'Identifier') continue;
      const view = entry.key.type === 'Literal' ? String(entry.key.value) : entry.key.type === 'Identifier' ? entry.key.name : undefined;
      const declaration = top.get(entry.value.name)?.[0];
      if (!view || declaration?.type !== 'CallExpression' || memberName(declaration.callee) !== 'define') continue;
      const load = propertyNamed(declaration.arguments[0], 'load');
      if (load?.type !== 'CallExpression' || memberName(load.callee) !== 'load') continue;
      if (loadPends(load.arguments.at(-1))) views.add(view);
    }
  }
  return views;
}

/**
 * Sprint 11 (red team RT-4, RT-1): sign-in handlers and their limits, from their own text.
 *   - a view whose accountLimit is "handler" must read `ctx.throttled` in every handler that signs
 *     in (LUXEL-E057): otherwise the per-account limit is gone;
 *   - a public view whose handler signs in, with no `identity`, has no per-account limit
 *     (LUXEL-W004, a warning: the address limit still applies).
 */
export function checkSignInLimits(
  file: string,
  source: string,
  refs: ReadonlyMap<string, readonly [string, string]>,
  view: (viewId: string) => { public?: boolean; identity?: string; accountLimit?: string } | undefined,
): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const { ref, at: offset, text } of eventSources(source, refs)) {
    if (!signsIn(text)) continue;
    const spec = view(ref[0]);
    const at = { file, ...position(source, offset) };
    if (spec?.accountLimit === 'handler' && !/\bthrottled\b/.test(text)) {
      out.push(diagnostic('LUXEL-E057', at, `The sign-in handler of "${ref[1]}" (view "${ref[0]}") never reads ctx.throttled, and the view's accountLimit is "handler": its per-account limit would be gone.`, 'Read ctx.throttled and ask for a second factor or a CAPTCHA when it is true, or use accountLimit "refuse" or "delay".'));
    } else if (spec?.public && !spec.identity) {
      out.push(diagnostic('LUXEL-W004', at, `The handler of "${ref[1]}" (view "${ref[0]}") signs in, and the view names no identity: only the per-address limit applies, no per-account limit.`, `Add identity: '<the username field>' to views.${ref[0]} in luxel.config.ts.`));
    }
  }
  return out;
}

/** The `views.<key>` → view id table from the generated .luxel/server.ts. */
export function viewRefs(types: string): Map<string, string> {
  const refs = new Map<string, string>();
  for (const m of types.matchAll(/^\s+([A-Za-z_$][\w$]*): viewRef<[^>]+>\("([^"]+)"\)/gm)) refs.set(m[1] as string, m[2] as string);
  return refs;
}

/** The `events.<key>` → [view, event] table from the generated .luxel/server.ts. */
export function eventRefs(types: string): Map<string, readonly [string, string]> {
  const refs = new Map<string, readonly [string, string]>();
  for (const m of types.matchAll(/^\s+([A-Za-z_$][\w$]*): eventRef<[^>]+>\("([^"]+)", "([^"]+)"\)/gm)) refs.set(m[1] as string, [m[2] as string, m[3] as string]);
  return refs;
}

/**
 * Sprint 12.3 (ADR-061): the same three checks for a SCREEN's event handler, on the handler
 * function's own text (the build holds the function and never calls it): LUXEL-E055 (a read that
 * writes), LUXEL-E057 (accountLimit "handler" and a sign-in that never reads ctx.throttled) and
 * LUXEL-W004 (a public sign-in with no identity).
 */
export function checkHandlerText(
  at: { file: string; line: number; column: number },
  view: string,
  event: string,
  text: string,
  spec: { read: boolean; route: { public?: boolean; identity?: string; accountLimit?: string } | undefined },
): Diagnostic[] {
  const out: Diagnostic[] = [];
  const why = spec.read ? readProblem(text) : null;
  if (why) out.push(diagnostic('LUXEL-E055', at, `The handler of "${event}" (view "${view}") is a read (effect: 'read') and ${why}.`, "A read changes nothing: no event id, no idempotency, a read-only connection. If it changes data, make it a write (remove effect: 'read' from its policy)."));
  if (signsIn(text)) {
    if (spec.route?.accountLimit === 'handler' && !/\bthrottled\b/.test(text)) {
      out.push(diagnostic('LUXEL-E057', at, `The sign-in handler of "${event}" (view "${view}") never reads ctx.throttled, and the view's accountLimit is "handler": its per-account limit would be gone.`, 'Read ctx.throttled and refuse or ask for a second factor when it is true, or set accountLimit to "refuse" or "delay".'));
    } else if (spec.route?.public && !spec.route.identity) {
      out.push(diagnostic('LUXEL-W004', at, `The handler of "${event}" (view "${view}") signs in, and the view names no identity: only the per-address limit applies, no per-account limit.`, "Add identity: '<the username input>' to the screen's route."));
    }
  }
  return out;
}

/** Sprint 12.3 (ADR-061): LUXEL-E056 for a static SCREEN's load, on the load function's own text. */
export function checkStaticLoadText(at: { file: string; line: number; column: number }, view: string, text: string): Diagnostic[] {
  const found = STATIC_READS.exec(text);
  return found
    ? [diagnostic('LUXEL-E056', at, `The load of the static view "${view}" reads "${found[1]}". A static view is filled once, at start-up, for everyone: there is no session, user, role or scope.`, 'Show only what is the same for everyone, or make the screen non-static (use load instead of staticLoad) to read the session.')]
    : [];
}

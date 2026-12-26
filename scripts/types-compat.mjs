#!/usr/bin/env node
// Public types compatibility, the declaration half (tests/types-compat/README.md): what a program can import from
// each package's entry points, in the built tree, against the previous released version's tarballs from npm.
// Every addition, change and removal must be in the committed allowlist (tests/types-compat/allowlist.json) with
// the hash of that exact change, a reason and whether a program written for the previous version can stop
// compiling.
//
//   node scripts/types-compat.mjs                    the changes, and which of them the allowlist covers
//   node scripts/types-compat.mjs --baseline 0.3.1   against another published version
//   node scripts/types-compat.mjs --entries          the unlisted changes as allowlist entries to complete
//   node scripts/types-compat.mjs --root <dir>       another checkout (built) instead of this one
//
// The comparison is the type checker's. For every export that both versions have, a generated probe file, compiled
// by `tsc`, assigns the old version's export to the new one's and the new one's to the old one's, with the same
// type arguments (`function t<S, M>(o: Old.Complete<S, M>, n: New.Complete<S, M>) { a = o; b = n }`). Both ways:
// the export is equivalent, and it is not a change, whatever its text (members in another order, a helper inlined).
// One way fails: a program written for the old version can stop compiling, computed, not declared. A CONTROL runs
// the same probe between the old version and a second copy of it: where the checker cannot relate a declaration to
// its own copy, the verdict is "it cannot say", and the comparison of the declaration's text decides, as before.
// The text comparison (a declaration file cut into its top-level statements, comments removed, white space
// collapsed) also finds the names: the probe needs each export's name, its meaning and its type parameters.
// Why a probe and not the compiler API: TypeScript 7 ships it only as `typescript/unstable/*`, without a way to
// instantiate two generic declarations with the same arguments; `tsc` on a probe file is the stable interface and
// answers for every instantiation. What this cannot see is in GAPS.md ("Public types compatibility").
// The baseline tarballs come from the registry (`npm pack <name>@<version>`) and are kept under
// node_modules/.cache/luxel-types-baseline/<version>/. Without them and without network it throws: it never passes
// by comparing nothing.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

const ROOT = resolve(import.meta.dirname, '..');
const STABLE = /^\d+\.\d+\.\d+$/;
const sha = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);
const order = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

/** The text without comments. Strings and template literals are copied as they are (a "//" inside one is not a comment). */
export function stripComments(text) {
  let out = '';
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      out += text.slice(i, end < 0 ? text.length : end).replace(/[^\n]/g, ''); // the line count stays
      i = end < 0 ? text.length : end + 2;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

const HEAD = /^(export\s+)?(declare\s+)?(default\s+)?(abstract\s+)?(function\*?|class|interface|type|const|let|var|enum|namespace|module|global)\b\s*([\w$]+|"[^"]*"|'[^']*')?/;

/** The top-level statements of a declaration file, each on one line: comments removed, white space collapsed. */
export function statements(source) {
  const out = [];
  for (const line of stripComments(source).split('\n')) {
    if (/^[A-Za-z]/.test(line) || out.length === 0) out.push(line);
    else out[out.length - 1] += `\n${line}`;
  }
  return out.map((raw) => raw.replace(/\s+/g, ' ').trim()).filter((text) => text !== '' && text !== 'export {};');
}

/**
 * The top-level declarations of a declaration file: Map<name, { exported, text, keywords }>. A statement starts at
 * a line whose first column holds a word and runs to the next such line, which is how tsc writes declaration files.
 * Overloads and merged declarations share a name: their texts are joined in file order, and `keywords` holds what
 * each was (interface, type, function, const, class…). Statements that declare nothing by name (`export { a }
 * from`, `export *`, `import`) are kept under the name "(module)".
 */
export function declarations(source) {
  const out = new Map();
  for (const text of statements(source)) {
    const m = HEAD.exec(text);
    const named = m && (m[6] || m[5] === 'global');
    const name = named ? (m[6] ?? 'global') : '(module)';
    const exported = named ? Boolean(m[1]) : true;
    const keywords = named ? [m[5]] : [];
    const seen = out.get(name);
    if (seen) out.set(name, { exported: seen.exported || exported, text: `${seen.text}\n${text}`, keywords: [...seen.keywords, ...keywords] });
    else out.set(name, { exported, text, keywords });
  }
  return out;
}

/** The module specifiers a declaration file names: `from '…'`, `import '…'`, `import('…')`. */
function specifiers(source) {
  const text = stripComments(source);
  return [...text.matchAll(/\b(?:from|import)\s*\(?\s*(['"])([^'"]+)\1/g)].map((m) => m[2]);
}

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(path));
    else out.push(path);
  }
  return out;
}

/** The `types` targets of an exports map (or of `types`), as { subpath, target }; a `*` pattern is kept as written. */
export function typeEntries(manifest) {
  const out = [];
  const typesOf = (value) => {
    if (typeof value === 'string') return /\.d\.[cm]?ts$/.test(value) || value.includes('*') ? value : null;
    if (value && typeof value === 'object') return typeof value.types === 'string' ? value.types : (typesOf(value.import) ?? typesOf(value.default));
    return null;
  };
  const map = manifest.exports;
  if (map && typeof map === 'object' && Object.keys(map).some((k) => k.startsWith('.'))) {
    for (const [subpath, value] of Object.entries(map)) {
      const target = typesOf(value);
      if (target) out.push({ subpath, target });
    }
  } else if (map) {
    const target = typesOf(map);
    if (target) out.push({ subpath: '.', target });
  }
  if (out.length === 0 && typeof manifest.types === 'string') out.push({ subpath: '.', target: manifest.types });
  return out;
}

/**
 * The public surface of one package directory: Map<key, { exported, text }>.
 *   `exports <subpath>`            what the manifest maps the subpath to (a program imports by subpath);
 *   `<file>.d.ts <name>`           a top-level declaration of a declaration file reachable from an entry point.
 * Reachable: the entry files, then every relative module they name, transitively. A declaration that is not
 * exported is kept too when its file is reachable: an exported type can be written in terms of it.
 * `patternFiles`: for a `*` pattern, the files to take (the other side's packed list), so a built tree's unpacked
 * files (dist/test) are not compared with a tarball that never had them.
 */
export function surface(dir, { patternFiles } = {}) {
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  // The package's own version as a string literal type (COMPILER_VERSION = "0.4.1") differs in every release.
  const ownVersion = (text) => text.replaceAll(`"${manifest.version}"`, '"<version>"');
  const out = new Map();
  const queue = [];
  const exportsMap = manifest.exports && typeof manifest.exports === 'object' ? manifest.exports : { '.': manifest.exports ?? manifest.main ?? null };
  for (const [subpath, value] of Object.entries(exportsMap)) out.set(`exports ${subpath}`, { exported: true, text: JSON.stringify(value) });
  if (manifest.bin) out.set('bin', { exported: true, text: JSON.stringify(manifest.bin) });
  for (const { target } of typeEntries(manifest)) {
    if (!target.includes('*')) queue.push(join(dir, target));
    else {
      const [before, after] = target.split('*');
      const base = join(dir, before);
      const under = existsSync(dirname(join(base, 'x'))) ? walk(dirname(join(base, 'x'))) : [];
      for (const file of under) {
        const rel = `./${posix.normalize(relative(dir, file).split('\\').join('/'))}`;
        if (!rel.startsWith(before) || !rel.endsWith(after) || !/\.d\.[cm]?ts$/.test(rel)) continue;
        if (patternFiles && !patternFiles.has(rel)) continue;
        queue.push(file);
      }
    }
  }
  const seen = new Set();
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const rel = relative(dir, file).split('\\').join('/');
    if (!existsSync(file)) {
      out.set(`${rel} (file)`, { exported: true, text: 'missing' });
      continue;
    }
    const source = readFileSync(file, 'utf8');
    for (const [name, declaration] of declarations(source)) out.set(`${rel} ${name}`, { exported: declaration.exported, text: ownVersion(declaration.text) });
    for (const spec of specifiers(source)) {
      if (!spec.startsWith('.')) continue;
      const base = join(dirname(file), spec);
      const candidates = [base.replace(/\.([cm]?)js$/, '.d.$1ts'), `${base}.d.ts`, join(base, 'index.d.ts')];
      const found = candidates.find((c) => /\.d\.[cm]?ts$/.test(c) && existsSync(c) && statSync(c).isFile());
      if (found) queue.push(found);
      else if (!/\.(json|css)$/.test(spec)) out.set(`${rel} (unresolved ${spec})`, { exported: true, text: 'missing' });
    }
  }
  return out;
}

/** The declaration files a package directory holds, as `./dist/…` paths (what a `*` pattern can reach). */
function declarationFiles(dir) {
  return new Set(walk(dir).filter((f) => /\.d\.[cm]?ts$/.test(f) && !f.includes(`${join(dir, 'node_modules')}`)).map((f) => `./${relative(dir, f).split('\\').join('/')}`));
}

/* ── The exports of an entry point ─────────────────────────────────── */

const TYPE_KEYWORDS = new Set(['interface', 'type', 'class', 'enum', 'namespace', 'module']);
const VALUE_KEYWORDS = new Set(['function', 'function*', 'const', 'let', 'var', 'class', 'enum', 'namespace', 'module']);

/** `a, type b, c as d` → [{ local, name, typeOnly }]. */
function clauseItems(list, typeOnly) {
  return list
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const m = /^(type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(item);
      return m ? { local: m[2], name: m[3] ?? m[2], typeOnly: typeOnly || Boolean(m[1]) } : null;
    })
    .filter(Boolean);
}

const resolveDts = (file, spec) => {
  const base = join(dirname(file), spec);
  return [base.replace(/\.([cm]?)js$/, '.d.$1ts'), `${base}.d.ts`, join(base, 'index.d.ts')].find((c) => /\.d\.[cm]?ts$/.test(c) && existsSync(c) && statSync(c).isFile());
};

/**
 * The type parameters of a declaration, from its text: [{ name, constraint }] ([] when it has none), or null when
 * they cannot be read. `export type Complete<S, M> = …`, `export interface A<V extends ViewSpec, Tx = unknown>`.
 */
export function typeParameters(text) {
  const m = /^(?:export\s+)?(?:declare\s+)?(?:abstract\s+)?(?:interface|type|class)\s+[\w$]+\s*/.exec(text);
  if (!m) return [];
  if (text[m[0].length] !== '<') return [];
  let depth = 0;
  let end = -1;
  for (let i = m[0].length; i < text.length; i += 1) {
    const c = text[i];
    if (c === '=' && text[i + 1] === '>') i += 1;
    else if (c === '<' || c === '(' || c === '[' || c === '{') depth += 1;
    else if (c === '>' || c === ')' || c === ']' || c === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) return null;
  const parts = [];
  let start = m[0].length + 1;
  depth = 0;
  for (let i = start; i <= end; i += 1) {
    const c = text[i];
    if (c === '=' && text[i + 1] === '>') i += 1;
    else if (i === end || (c === ',' && depth === 0)) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    } else if (c === '<' || c === '(' || c === '[' || c === '{') depth += 1;
    else if (c === '>' || c === ')' || c === ']' || c === '}') depth -= 1;
  }
  const out = [];
  for (const part of parts) {
    const p = /^(?:(?:const|in|out)\s+)*([\w$]+)(?:\s+extends\s+([\s\S]+?))?(?:\s+=\s+[\s\S]+)?$/.exec(part.replace(/\s+=\s+(?![\s\S]*\bextends\b)[\s\S]+$/, (d) => d));
    if (!p) return null;
    // A default (`= X`) is cut from the constraint: the first top-level " = " after `extends`.
    let constraint = p[2] ?? null;
    if (constraint) {
      let d = 0;
      for (let i = 0; i < constraint.length; i += 1) {
        const c = constraint[i];
        if (c === '=' && constraint[i + 1] === '>') i += 1;
        else if (c === '<' || c === '(' || c === '[' || c === '{') d += 1;
        else if (c === '>' || c === ')' || c === ']' || c === '}') d -= 1;
        else if (c === '=' && d === 0 && constraint[i - 1] === ' ' && constraint[i + 1] === ' ') {
          constraint = constraint.slice(0, i).trim();
          break;
        }
      }
    }
    out.push({ name: p[1], constraint });
  }
  return out;
}

/**
 * What a module exports, by name: Map<name, { type, value, file, declaration, text, parameters, opaque }>.
 * `type` / `value`: which meanings the name has. `opaque`: the name is exported but this reader cannot describe
 * it (a namespace, a name that comes from another package, a default export). Follows `export … from './x.js'`
 * and `export * from './x.js'` inside the package; `stars` collects the packages re-exported whole.
 */
export function moduleExports(dir, file, { seen = new Set(), stars = new Set() } = {}) {
  const out = new Map();
  if (seen.has(file) || !existsSync(file)) return out;
  seen.add(file);
  const source = readFileSync(file, 'utf8');
  const rel = relative(dir, file).split('\\').join('/');
  const declared = declarations(source);
  const describeExport = (name, d) => ({
    type: d.keywords.some((k) => TYPE_KEYWORDS.has(k)),
    value: d.keywords.some((k) => VALUE_KEYWORDS.has(k)),
    file: rel,
    declaration: name,
    text: d.text,
    parameters: d.keywords.some((k) => k === 'namespace' || k === 'module') ? null : typeParameters(d.text.split('\n')[0]),
    opaque: d.keywords.some((k) => k === 'namespace' || k === 'module'),
  });
  const external = (spec) => ({ type: true, value: true, file: spec, declaration: '(another package)', text: `from ${spec}`, parameters: null, opaque: true });
  const imports = new Map();
  const moduleLines = (declared.get('(module)')?.text ?? '').split('\n').filter(Boolean);
  for (const line of moduleLines) {
    const named = /^import (type )?\{(.*)\} from ['"](.+)['"];?$/.exec(line);
    if (named) for (const item of clauseItems(named[2], Boolean(named[1]))) imports.set(item.name, { spec: named[3], imported: item.local, typeOnly: item.typeOnly });
    const whole = /^import (?:type )?(?:\* as )?([\w$]+) from ['"](.+)['"];?$/.exec(line);
    if (whole) imports.set(whole[1], { spec: whole[2], imported: null });
  }
  /** The exports of another package of the same installed tree (<tree>/node_modules/<name>), by its entry point. */
  const installed = (spec) => {
    const at = dir.lastIndexOf(`${sep}node_modules${sep}`);
    const [, pkg, sub] = /^((?:@[^/]+\/)?[^/]+)(\/.*)?$/.exec(spec) ?? [];
    const other = at >= 0 && pkg ? join(dir.slice(0, at), 'node_modules', pkg) : null;
    if (!other || !existsSync(join(other, 'package.json'))) return null;
    const entry = typeEntries(JSON.parse(readFileSync(join(other, 'package.json'), 'utf8'))).find((e) => e.subpath === `.${sub ?? ''}`);
    return entry && !entry.target.includes('*') ? moduleExports(other, join(other, entry.target), { stars }) : null;
  };
  const from = (spec, name, typeOnly) => {
    if (!spec.startsWith('.')) {
      const found = installed(spec)?.get(name);
      if (!found) return external(spec);
      return typeOnly ? { ...found, value: false } : found;
    }
    const target = resolveDts(file, spec);
    const found = target ? moduleExports(dir, target, { seen: new Set(seen), stars }).get(name) : undefined;
    if (!found) return { type: true, value: true, file: spec, declaration: name, text: `unresolved ${spec} ${name}`, parameters: null, opaque: true };
    return typeOnly ? { ...found, value: false } : found;
  };
  const local = (name, typeOnly) => {
    const d = declared.get(name);
    if (d && name !== '(module)') return typeOnly ? { ...describeExport(name, d), value: false } : describeExport(name, d);
    const imported = imports.get(name);
    if (imported?.imported) return from(imported.spec, imported.imported, typeOnly || imported.typeOnly);
    return { type: true, value: true, file: rel, declaration: name, text: `unresolved ${name}`, parameters: null, opaque: true };
  };
  for (const [name, d] of declared) if (name !== '(module)' && d.exported) out.set(/\bexport\s+(?:declare\s+)?default\b/.test(d.text) ? 'default' : name, describeExport(name, d));
  for (const line of moduleLines) {
    const star = /^export \* from ['"](.+)['"];?$/.exec(line);
    const starAs = /^export \* as ([\w$]+) from ['"](.+)['"];?$/.exec(line);
    const list = /^export (type )?\{(.*)\}(?: from ['"](.+)['"])?;?$/.exec(line);
    const dflt = /^export default ([\w$]+);?$/.exec(line);
    if (star) {
      if (!star[1].startsWith('.')) {
        const names = installed(star[1]);
        if (!names) stars.add(star[1]);
        else for (const [name, info] of names) if (name !== 'default' && !out.has(name)) out.set(name, info);
      } else {
        const target = resolveDts(file, star[1]);
        if (target) for (const [name, info] of moduleExports(dir, target, { seen: new Set(seen), stars })) if (name !== 'default' && !out.has(name)) out.set(name, info);
      }
    } else if (starAs) out.set(starAs[1], external(starAs[2]));
    else if (list) for (const item of clauseItems(list[2], Boolean(list[1]))) out.set(item.name, list[3] ? from(list[3], item.local, item.typeOnly) : local(item.local, item.typeOnly));
    else if (dflt) out.set('default', local(dflt[1], false));
  }
  return out;
}

/** The exports of every types entry point of a package: Map<subpath, Map<name, info>>; `stars` as in moduleExports. */
export function entryExports(dir) {
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const out = new Map();
  const stars = new Set();
  for (const { subpath, target } of typeEntries(manifest)) {
    if (target.includes('*')) continue; // a pattern names files, not a module a program is documented to import
    out.set(subpath, { file: target, names: moduleExports(dir, join(dir, target), { stars }) });
  }
  return { entries: out, stars };
}

/* ── Probes: what the type checker says about two versions of an export ── */

/** The name inside a module namespace: `Old.Complete`. */
const member = (side, name) => (/^[A-Za-z_$][\w$]*$/.test(name) ? `${side}.${name}` : `${side}[${JSON.stringify(name)}]`);

/**
 * The probe of one export, as lines of TypeScript and what an error on each line means. Both versions of the
 * export are written with the SAME type arguments (the old declaration's type parameters, with their constraints),
 * so the checker relates them for every instantiation, not for one.
 *   type meaning   `o: A.N<P…>`, `n: B.N<P…>`, then `a = o` (A's value where B's is asked) and `b = n` (the reverse);
 *   value meaning  the same with `typeof A.N` and `typeof B.N`.
 * `typeNames`: the type names the old entry exports, to write a constraint's own references as `A.<name>`.
 */
export function probeLines(id, name, info, typeNames) {
  const blocks = [];
  if (info.opaque) return blocks;
  const qualify = (text) => text.replace(/(?<![.\w$'"`])([A-Z][\w$]*)\b(?!\s*\??:)/g, (word) => (typeNames.has(word) ? `A.${word}` : word));
  if (info.type) {
    if (info.parameters === null) return [{ meaning: 'type', unreadable: true, lines: [] }];
    const own = new Set(info.parameters.map((p) => p.name));
    const params = info.parameters.map((p) => (p.constraint ? `${p.name} extends ${qualify(p.constraint).replace(/\bA\.([\w$]+)/g, (all, word) => (own.has(word) ? word : all))}` : p.name));
    const args = info.parameters.length ? `<${info.parameters.map((p) => p.name).join(', ')}>` : '';
    blocks.push({
      meaning: 'type',
      lines: [
        [`function t${id}${params.length ? `<${params.join(', ')}>` : ''}(`, 'setup'],
        [`  o: ${member('A', name)}${args},`, 'setup'],
        [`  n: ${member('B', name)}${args},`, 'arguments'],
        ['): unknown {', 'setup'],
        ['  let a = n; let b = o;', 'setup'],
        ['  a = o;', 'oldToNew'],
        ['  b = n;', 'newToOld'],
        ['  return [a, b];', 'setup'],
        ['}', 'setup'],
      ],
    });
  }
  if (info.value) {
    blocks.push({
      meaning: 'value',
      lines: [
        [`function v${id}(`, 'setup'],
        [`  o: typeof ${member('A', name)},`, 'setup'],
        [`  n: typeof ${member('B', name)},`, 'setup'],
        ['): unknown {', 'setup'],
        ['  let a = n; let b = o;', 'setup'],
        ['  a = o;', 'oldToNew'],
        ['  b = n;', 'newToOld'],
        ['  return [a, b];', 'setup'],
        ['}', 'setup'],
      ],
    });
  }
  return blocks;
}

/**
 * Copies the declaration files and manifests of some packages into <to>/node_modules/<name>, as an installed
 * tree. A `unique symbol` is written as a string literal type named after its constant: two versions of a
 * package declare two different unique symbols, which would make every type keyed by one unrelated to itself.
 * The package's own version as a literal type (`COMPILER_VERSION = "0.4.1"`) is written as "<version>". A class's
 * private members (`#private;`, `private x;`) are left out: they carry no type, and only make the class nominal.
 */
function declarationTree(to, dirs, { versionSuffix = '' } = {}) {
  rmSync(to, { recursive: true, force: true });
  for (const [name, from] of dirs) {
    const target = join(to, 'node_modules', name);
    mkdirSync(target, { recursive: true });
    const manifest = JSON.parse(readFileSync(join(from, 'package.json'), 'utf8'));
    const ownVersion = `"${manifest.version}"`;
    // `versionSuffix`: the checker treats two installed copies of one name and version as one package.
    writeFileSync(join(target, 'package.json'), JSON.stringify({ ...manifest, version: `${manifest.version}${versionSuffix}` }));
    for (const file of existsSync(join(from, 'dist')) ? walk(join(from, 'dist')) : []) {
      if (!/\.d\.[cm]?ts$/.test(file)) continue;
      const out = join(target, relative(from, file));
      mkdirSync(dirname(out), { recursive: true });
      const text = readFileSync(file, 'utf8')
        .replace(/\b(const\s+([\w$]+)\s*:\s*)unique symbol\b/g, (_all, head, constant) => `${head}"unique symbol ${constant}"`)
        .replace(/^\s*(?:#private|private\s+(?:static\s+)?(?:readonly\s+)?[\w$]+);\s*$/gm, '') // private members make a class unrelated to its own copy
        .replaceAll(ownVersion, '"<version>"'); // the package's own version as a literal type differs in every release
      writeFileSync(out, text);
    }
  }
}

const TSC = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');

/**
 * Asks the type checker about every export that both versions have. Returns Map<`${package} ${subpath} ${name}`,
 * { verdict, oldToNew, newToOld, detail }>:
 *   'equivalent'  each version's export is assignable to the other's, for every type argument;
 *   'breaks'      a program written for the old one can stop compiling: for a type, either direction fails (a
 *                 program may build a value of it, or read one); for a value, the new one is not usable where
 *                 the old one was; or the old type arguments are no longer accepted;
 *   'compatible'  a value whose new type is usable wherever the old one was, but is not the same;
 *   'unknown'     the probe cannot say: the export is opaque to this reader, or the CONTROL fails. The control is
 *                 the same probe between the old version and a second copy of the old version: when the checker
 *                 cannot relate a declaration to itself, its answer for old against new means nothing.
 */
export function probe({ work, previous, current, typeRoots }) {
  declarationTree(join(work, 'old'), previous);
  declarationTree(join(work, 'same'), previous, { versionSuffix: '-control' });
  declarationTree(join(work, 'new'), current);
  const dir = join(work, 'probes');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const index = new Map(); // file → line → { key, meaning, role }
  const results = new Map();
  let id = 0;
  let file = 0;
  for (const [name] of current) {
    if (!previous.has(name)) continue;
    const before = entryExports(join(work, 'old', 'node_modules', name)).entries;
    const after = entryExports(join(work, 'new', 'node_modules', name)).entries;
    for (const [subpath, was] of before) {
      const now = after.get(subpath);
      if (!now) continue;
      const typeNames = new Set([...was.names].filter(([, info]) => info.type && !info.opaque).map(([n]) => n));
      const importOf = (tree, target) => `../${tree}/node_modules/${name}/${target.replace(/^\.\//, '').replace(/\.d\.([cm]?)ts$/, '.$1js')}`;
      file += 1;
      for (const [suffix, other, otherTarget] of [['control', 'same', was.file], ['probe', 'new', now.file]]) {
        const lines = [`import type * as A from ${JSON.stringify(importOf('old', was.file))};`, `import type * as B from ${JSON.stringify(importOf(other, otherTarget))};`];
        const map = new Map();
        for (const [exported, info] of was.names) {
          if (!now.names.has(exported)) continue;
          const key = `${name} ${subpath} ${exported}`;
          if (!results.has(key)) results.set(key, { verdict: 'equivalent', oldToNew: true, newToOld: true, detail: '', control: true, opaque: info.opaque || now.names.get(exported).opaque });
          id += 1;
          for (const block of probeLines(id, exported, info, typeNames)) {
            if (block.unreadable) results.get(key).opaque = true;
            for (const [text, role] of block.lines) {
              lines.push(text);
              map.set(lines.length, { key, meaning: block.meaning, role });
            }
          }
        }
        const path = join(dir, `p${file}.${suffix}.ts`);
        writeFileSync(path, `${lines.join('\n')}\n`);
        index.set(`p${file}.${suffix}.ts`, { map, control: suffix === 'control' });
      }
    }
  }
  writeFileSync(join(work, 'tsconfig.json'), JSON.stringify({ compilerOptions: { target: 'ES2023', lib: ['ES2023'], module: 'ESNext', moduleResolution: 'Bundler', strict: true, noEmit: true, skipLibCheck: true, noErrorTruncation: true, types: ['node'], typeRoots }, include: ['probes/*.ts'] }));
  const run = spawnSync(process.execPath, [TSC, '-p', join(work, 'tsconfig.json'), '--pretty', 'false'], { encoding: 'utf8', cwd: work, maxBuffer: 256 * 1024 * 1024 });
  const errors = [];
  for (const line of run.stdout.split('\n')) {
    const m = /^(?:\S*\/)?probes\/(p\d+\.(?:control|probe)\.ts)\((\d+),\d+\): error (TS\d+): (.*)$/.exec(line.split('\\').join('/'));
    if (m) errors.push({ file: m[1], line: Number(m[2]), code: m[3], message: m[4] });
    else if (/^\s+\S/.test(line) && errors.length > 0) errors[errors.length - 1].message += ` ⏎ ${line.trim()}`;
    else if (/error TS\d+/.test(line)) throw new Error(`types-compat: the probe did not compile outside its own lines: ${line.slice(0, 300)}`);
  }
  if (run.status !== 0 && errors.length === 0) throw new Error(`types-compat: tsc failed on the probes (exit ${run.status}): ${`${run.stdout}${run.stderr}`.slice(0, 600)}`);
  for (const error of errors) {
    const at = index.get(error.file);
    const where = at?.map.get(error.line);
    if (!where) throw new Error(`types-compat: a probe error on a line that is not a probe: ${error.file}:${error.line} ${error.message.slice(0, 200)}`);
    const result = results.get(where.key);
    if (at.control || where.role === 'setup') result.control = false;
    else if (where.role === 'arguments') Object.assign(result, { arguments: false, detail: result.detail || `${error.code} ${error.message}` });
    else {
      result[`${where.meaning}:${where.role}`] = false;
      result[where.role] = false;
      result.detail ||= `${error.code} ${error.message}`;
    }
  }
  for (const result of results.values()) {
    // `import("<work>/old/node_modules/@scope/pkg/dist/src/x").T` reads as `old:T`.
    result.detail = result.detail.replace(/import\("[^"]*?\/(old|new|same)\/node_modules\/[^"]*"\)\./g, '$1:');
    if (result.opaque || !result.control) result.verdict = 'unknown';
    else if (result.arguments === false || result['type:oldToNew'] === false || result['type:newToOld'] === false || result['value:newToOld'] === false) result.verdict = 'breaks';
    else if (result['value:oldToNew'] === false) result.verdict = 'compatible';
  }
  return results;
}

/** The differences between two surfaces: [{ key, kind: 'changed' | 'removed' | 'added', exported, before, after }]. */
export function compare(before, after) {
  const out = [];
  for (const [key, was] of before) {
    const now = after.get(key);
    if (!now) out.push({ key, kind: 'removed', exported: was.exported, before: was.text, after: null });
    else if (now.text !== was.text) out.push({ key, kind: 'changed', exported: was.exported || now.exported, before: was.text, after: now.text });
  }
  for (const [key, now] of after) if (!before.has(key)) out.push({ key, kind: 'added', exported: now.exported, before: null, after: now.text });
  return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** What an allowlist entry pins: the kind, the text before and after, and the checker's verdict. Any further change is a new entry. */
export const fingerprint = (change) => sha(`${change.kind}\n${change.before ?? ''}\n${change.after ?? ''}\n${change.computed ?? ''}`);

/** The published packages of a checkout: [{ dir, name, version }]. */
export function packages(root = ROOT) {
  return readdirSync(join(root, 'packages'))
    .filter((d) => existsSync(join(root, 'packages', d, 'package.json')))
    .map((d) => ({ dir: join(root, 'packages', d), ...JSON.parse(readFileSync(join(root, 'packages', d, 'package.json'), 'utf8')) }))
    .filter((m) => !m.private)
    .map(({ dir, name, version }) => ({ dir, name, version }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

/**
 * The version to compare with, from the repository alone: the newest release section of CHANGELOG.md that is older
 * than the version in the package manifests. The manifests' own version may not be published yet (a release head);
 * every older section is.
 */
export function baselineVersion(root = ROOT) {
  const versions = new Set(packages(root).map((p) => p.version));
  if (versions.size !== 1) throw new Error(`the packages do not share one version: ${[...versions].join(', ')}`);
  const [current] = versions;
  const base = current.replace(/-.*$/, '');
  const released = [...readFileSync(join(root, 'CHANGELOG.md'), 'utf8').matchAll(/^## \[(\d+\.\d+\.\d+)\] - \d{4}-\d{2}-\d{2}\s*$/gm)].map((m) => m[1]);
  const older = released.filter((v) => STABLE.test(v) && order(v, base) < 0).sort(order);
  if (older.length === 0) throw new Error(`CHANGELOG.md has no release section older than ${current}`);
  return older[older.length - 1];
}

const tarballName = (name, version) => `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`;

/**
 * The unpacked tarballs of a published version: Map<package name, directory>. Each is fetched once with `npm pack`
 * (the registry's integrity check applies) and unpacked next to it. A tarball that cannot be fetched is an error
 * that names the package, the version and npm's own message.
 */
export function fetchBaseline(version, names, { cache = join(ROOT, 'node_modules', '.cache', 'luxel-types-baseline') } = {}) {
  const dir = join(cache, version);
  mkdirSync(dir, { recursive: true });
  const out = new Map();
  for (const name of names) {
    const tarball = join(dir, tarballName(name, version));
    const unpacked = join(dir, tarballName(name, version).replace(/\.tgz$/, ''));
    if (!existsSync(join(unpacked, 'package', 'package.json'))) {
      if (!existsSync(tarball)) {
        const run = spawnSync('npm', ['pack', '--silent', `${name}@${version}`, '--pack-destination', dir], { encoding: 'utf8', cwd: dir, env: { ...process.env, npm_config_fund: 'false', npm_config_audit: 'false' } });
        if (run.status !== 0 || !existsSync(tarball)) {
          throw new Error(`types-compat: cannot fetch ${name}@${version} from the registry (npm pack, exit ${run.status}): ${`${run.stderr ?? ''}${run.error?.message ?? ''}`.trim().split('\n').slice(0, 4).join(' | ').slice(0, 400)}\nThe comparison needs the previous release's tarballs: network to the npm registry, or a filled cache in ${dir}. Nothing was compared.`);
        }
      }
      const tmp = `${unpacked}.tmp-${process.pid}`;
      rmSync(tmp, { recursive: true, force: true });
      mkdirSync(tmp, { recursive: true });
      const tar = spawnSync('tar', ['-xzf', tarball, '-C', tmp], { encoding: 'utf8' });
      if (tar.status !== 0) throw new Error(`types-compat: ${tarball} does not unpack: ${tar.stderr.trim().slice(0, 300)}`);
      rmSync(unpacked, { recursive: true, force: true });
      renameSync(tmp, unpacked);
    }
    out.set(name, join(unpacked, 'package'));
  }
  return out;
}

/**
 * A directory where a program resolves the packages of a published version, as an installed app would:
 * <cache>/<version>/app/node_modules/<name> holds a copy of each unpacked tarball. Returns the app directory.
 */
export function baselineApp(version, names, options) {
  const unpacked = fetchBaseline(version, names, options);
  const app = join(dirname(dirname([...unpacked.values()][0])), 'app');
  for (const [name, from] of unpacked) {
    const to = join(app, 'node_modules', name);
    if (existsSync(join(to, 'package.json'))) continue;
    rmSync(to, { recursive: true, force: true });
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to, { recursive: true });
  }
  return app;
}

/**
 * The comparison of a built checkout with a published version: { baseline, compared, probed, verdicts, changes }.
 * Each change is { package, key, kind, computed, before, after, detail, hash }:
 *   key       `<subpath> <name>` for an export of an entry point (`./screen Complete`); `exports <subpath>` for an
 *             entry of the exports map; `<file> <name>` for a declaration no export describes (see below);
 *   kind      'added' | 'removed' | 'changed';
 *   computed  what the type checker says (see `probe`): 'breaks', 'compatible' or 'unknown'; null for an added
 *             name and for the exports map. An export the checker finds equivalent in both versions is NOT a
 *             change, whatever its text: members in another order, a helper type inlined, a renamed parameter.
 * The text comparison remains as the fallback, where the checker cannot say:
 *   - an export whose verdict is 'unknown' is a change when its own declaration's text changed;
 *   - in a package with such an export, or with a `*` pattern in its exports map, a changed or removed
 *     declaration that is not itself a probed export is a change (`<file> <name>`): it may be what the
 *     unprobed export is made of.
 * A package the baseline does not have is not compared.
 */
export function diffAgainstBaseline({ root = ROOT, baseline = baselineVersion(root), cache } = {}) {
  const current = packages(root);
  const previous = fetchBaseline(baseline, current.map((p) => p.name), cache ? { cache } : undefined);
  for (const pkg of current) {
    const hasTypes = typeEntries(JSON.parse(readFileSync(join(pkg.dir, 'package.json'), 'utf8'))).length > 0;
    if (hasTypes && !existsSync(join(pkg.dir, 'dist'))) throw new Error(`types-compat: ${pkg.name} is not built (${relative(root, pkg.dir)}/dist is missing); run the build first`);
  }
  const work = join(dirname(dirname([...previous.values()][0])), 'probe');
  const typeRoots = [existsSync(join(root, 'node_modules', '@types')) ? join(root, 'node_modules', '@types') : join(ROOT, 'node_modules', '@types')];
  const verdicts = probe({ work, previous, current: new Map(current.map((p) => [p.name, p.dir])), typeRoots });
  const tally = { equivalent: 0, breaks: 0, compatible: 0, unknown: 0 };
  for (const v of verdicts.values()) tally[v.verdict] += 1;
  const changes = [];
  let compared = 0;
  for (const pkg of current) {
    const push = (change) => changes.push({ package: pkg.name, computed: null, detail: '', before: null, after: null, ...change });
    const was = previous.get(pkg.name);
    const before = surface(was);
    const after = surface(pkg.dir, { patternFiles: declarationFiles(was) });
    compared += after.size;
    const text = compare(before, after);
    for (const change of text) if (change.key.startsWith('exports ') || change.key === 'bin') push({ key: change.key, kind: change.kind, before: change.before, after: change.after });
    const old = entryExports(join(work, 'old', 'node_modules', pkg.name));
    const now = entryExports(join(work, 'new', 'node_modules', pkg.name));
    const probedDeclarations = new Set();
    let fallback = typeEntries(JSON.parse(readFileSync(join(pkg.dir, 'package.json'), 'utf8'))).some((e) => e.target.includes('*')) || old.stars.size > 0 || now.stars.size > 0;
    for (const [subpath, oldEntry] of old.entries) {
      const newEntry = now.entries.get(subpath);
      if (!newEntry) continue; // the exports map entry is gone: one change, above
      for (const [name, info] of oldEntry.names) {
        const next = newEntry.names.get(name);
        const key = `${subpath} ${name}`;
        if (!next) {
          push({ key, kind: 'removed', computed: 'breaks', before: info.text, detail: 'the name is no longer exported' });
          continue;
        }
        const verdict = verdicts.get(`${pkg.name} ${subpath} ${name}`);
        if (verdict.verdict === 'unknown') {
          fallback = true;
          if (info.text !== next.text) push({ key, kind: 'changed', computed: 'unknown', before: info.text, after: next.text, detail: verdict.opaque ? 'not probed (a namespace, or a name this reader cannot follow)' : 'the checker cannot relate this declaration to its own copy' });
          continue;
        }
        probedDeclarations.add(`${next.file} ${next.declaration}`);
        if (verdict.verdict !== 'equivalent') push({ key, kind: 'changed', computed: verdict.verdict, before: info.text, after: next.text, detail: verdict.detail, oldToNew: verdict.oldToNew, newToOld: verdict.newToOld });
      }
      for (const [name, info] of newEntry.names) if (!oldEntry.names.has(name)) push({ key: `${subpath} ${name}`, kind: 'added', after: info.text });
    }
    if (fallback) {
      for (const change of text) {
        if (change.kind === 'added' || change.key.startsWith('exports ') || change.key === 'bin' || change.key.endsWith(' (module)')) continue;
        if (probedDeclarations.has(change.key)) continue;
        // An export with an unknown verdict already stands for its own declaration.
        const own = [...now.entries.values()].some((entry) => [...entry.names.values()].some((info) => `${info.file} ${info.declaration}` === change.key));
        if (!own) push({ key: change.key, kind: change.kind, computed: 'unknown', before: change.before, after: change.after, detail: 'text only: not an export the checker could compare' });
      }
    }
  }
  for (const change of changes) change.hash = fingerprint(change);
  if (compared === 0 || verdicts.size === 0) throw new Error('types-compat: no declaration was found in the built tree; nothing was compared');
  changes.sort((a, b) => (`${a.package} ${a.key}` < `${b.package} ${b.key}` ? -1 : 1));
  return { baseline, compared, probed: verdicts.size, verdicts: tally, changes };
}

const VERDICT = new Set(['yes', 'no']);

/**
 * Checks the changes against the allowlist: { baseline, entries: [{ package, declaration, kind, hash, reason,
 * breaksPreviousPrograms, approvedBy }] }. `declaration` is the change's key. Returns { problems, covered }.
 *   - a change without an entry of the same package, key, kind and hash: a problem. An ADDED export or exports
 *     map entry needs one too: what a release adds to the public surface is reviewed like what it changes;
 *   - an entry that matches no change (the change is gone, or the declaration changed again): a problem;
 *   - an entry without a reason, without yes/no, or "yes" without who approved it: a problem;
 *   - an entry that says "no" where the checker computed a break, or for a removed name: a problem. The answer
 *     to "can a program written for the previous release stop compiling" is computed where it can be;
 *   - an allowlist written against another baseline: a problem (it was reviewed against other declarations).
 */
export function checkAllowlist(result, allowlist) {
  const problems = [];
  const entries = allowlist.entries ?? [];
  if (allowlist.baseline !== result.baseline) problems.push(`the allowlist was reviewed against ${allowlist.baseline}, the baseline is ${result.baseline}: review it again (entries of a release that is now the baseline are removed)`);
  const idOf = (e) => `${e.package} | ${e.declaration} | ${e.kind} | ${e.hash}`;
  const byId = new Map();
  for (const entry of entries) {
    const id = idOf(entry);
    if (byId.has(id)) problems.push(`duplicate entry: ${id}`);
    byId.set(id, entry);
    if (typeof entry.reason !== 'string' || entry.reason.trim().length < 10 || entry.reason.includes('\n')) problems.push(`entry without a one-line reason: ${id}`);
    if (!VERDICT.has(entry.breaksPreviousPrograms)) problems.push(`entry without breaksPreviousPrograms "yes" or "no": ${id}`);
    if (entry.breaksPreviousPrograms === 'yes' && (typeof entry.approvedBy !== 'string' || entry.approvedBy.trim() === '')) problems.push(`a "yes" entry names who approved the break (approvedBy): ${id}`);
  }
  const used = new Set();
  const covered = [];
  for (const change of result.changes) {
    const id = `${change.package} | ${change.key} | ${change.kind} | ${change.hash}`;
    const entry = byId.get(id);
    if (!entry) {
      problems.push(`unlisted ${change.kind} ${change.computed === 'breaks' ? '(computed: a previous program can stop compiling) ' : ''}declaration: ${change.package} ${change.key} (hash ${change.hash})`);
      continue;
    }
    used.add(id);
    covered.push({ ...change, entry });
    if ((change.computed === 'breaks' || change.kind === 'removed') && entry.breaksPreviousPrograms === 'no') problems.push(`the entry says "no", the type checker says a previous program can stop compiling: ${id} (${change.detail.slice(0, 160)})`);
  }
  for (const id of byId.keys()) if (!used.has(id)) problems.push(`entry that matches no change (remove it, or the declaration changed again): ${id}`);
  return { problems, covered };
}

export const ALLOWLIST = join(ROOT, 'tests', 'types-compat', 'allowlist.json');

function main() {
  const { values } = parseArgs({ options: { baseline: { type: 'string' }, root: { type: 'string' }, entries: { type: 'boolean', default: false }, allowlist: { type: 'string' } } });
  const root = values.root ? resolve(values.root) : ROOT;
  const result = diffAgainstBaseline({ root, ...(values.baseline ? { baseline: values.baseline } : {}) });
  const allowlistPath = values.allowlist ? resolve(values.allowlist) : join(root, 'tests', 'types-compat', 'allowlist.json');
  const allowlist = existsSync(allowlistPath) ? JSON.parse(readFileSync(allowlistPath, 'utf8')) : { baseline: result.baseline, entries: [] };
  const { problems, covered } = checkAllowlist(result, allowlist);
  const listed = (c) => covered.some((k) => k.package === c.package && k.key === c.key && k.kind === c.kind);
  // The part of a declaration where the two texts start to differ.
  const clip = (text, other) => {
    let i = 0;
    while (other && i < text.length && text[i] === other[i]) i += 1;
    const from = Math.max(0, i - 50);
    return `${from > 0 ? '…' : ''}${text.slice(from, from + 170)}${from + 170 < text.length ? '…' : ''}`.replaceAll('\n', ' ⏎ ');
  };
  if (values.entries) {
    const missing = result.changes.filter((c) => !listed(c));
    console.log(JSON.stringify(missing.map((c) => ({ package: c.package, declaration: c.key, kind: c.kind, hash: c.hash, reason: '', breaksPreviousPrograms: c.computed === 'breaks' || c.kind === 'removed' ? 'yes' : '', ...(c.computed === 'breaks' || c.kind === 'removed' ? { approvedBy: '' } : {}) })), null, 2));
    return missing.length === 0 ? 0 : 1;
  }
  const v = result.verdicts;
  console.log(`types-compat: against ${result.baseline}: ${result.probed} exports of ${packages(root).length} packages asked of the type checker (${v.equivalent} equivalent, ${v.breaks} break, ${v.compatible} compatible, ${v.unknown} it cannot say); ${result.compared} declarations compared as text; ${result.changes.length} change(s)`);
  for (const c of result.changes) {
    const computed = c.computed === 'breaks' ? 'BREAKS' : (c.computed ?? '');
    console.log(`  ${c.kind.padEnd(7)} ${computed.padEnd(10)} ${(listed(c) ? 'listed' : 'UNLISTED').padEnd(8)} ${c.package} ${c.key}`);
    if (c.computed === 'breaks' && c.kind === 'changed') console.log(`      ${[c.oldToNew === false ? "a value of the old type is not accepted as the new one" : '', c.newToOld === false ? "a value of the new type is not accepted as the old one" : ''].filter(Boolean).join('; ')}`);
    if (c.detail && (c.computed === 'breaks' || !listed(c))) console.log(`      ${c.detail.slice(0, 420)}`);
    if (!listed(c) && c.kind === 'changed') {
      if (c.before && c.before !== c.after) console.log(`      - ${clip(c.before, c.after)}`);
      if (c.after && c.before !== c.after) console.log(`      + ${clip(c.after, c.before)}`);
    }
  }
  for (const problem of problems) console.log(`  PROBLEM ${problem.slice(0, 400)}`);
  console.log(`types-compat: ${problems.length === 0 ? 'OK' : 'FAIL'} (${covered.length} listed, ${problems.length} problem(s))`);
  return problems.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.filename === realpathSync(process.argv[1])) {
  try {
    process.exit(main());
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
}

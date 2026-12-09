#!/usr/bin/env node
// This file is the production bootstrap. Its only dependencies before verification are Node built-ins.
import { createHash, createPublicKey, randomBytes, verify as edVerify, type KeyObject } from 'node:crypto';
import { accessSync, constants, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

type Provenance = import('./provenance.js').Provenance;

export const PROVENANCE_FILE = '.luxel/provenance.json';
export const SIGNATURE_FILE = '.luxel/provenance.sig';
const excluded = new Set([PROVENANCE_FILE, SIGNATURE_FILE]);

export interface ProvenanceKey {
  kid: string;
  key: KeyObject;
}

const KID = /^[A-Za-z0-9_-]{1,16}$/;
export const sha256 = (body: Buffer | string): string => `sha256-${createHash('sha256').update(body).digest('base64')}`;

export const keyPart = (spec: string, what: string): { kid: string; raw: Buffer } => {
  const at = spec.indexOf(':');
  const kid = spec.slice(0, at).trim();
  if (at < 1 || !KID.test(kid)) throw new Error(`invalid ${what} key id`);
  const raw = Buffer.from(spec.slice(at + 1).trim(), 'base64url');
  if (raw.length !== 32) throw new Error(`${what} key "${kid}" must be 32 bytes (base64url)`);
  return { kid, raw };
};

/** LUXEL_PROVENANCE_KEYS: "kid:<base64url public key>[,…]" (32-byte ed25519 public keys). */
export function parseProvenanceKeys(spec: string | undefined): ProvenanceKey[] {
  if (!spec) throw new Error('LUXEL_PROVENANCE_KEYS is not set');
  const keys = spec.split(',').map((part) => {
    const { kid, raw } = keyPart(part, 'provenance');
    return { kid, key: createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') }, format: 'jwk' }) };
  });
  if (new Set(keys.map((k) => k.kid)).size !== keys.length) throw new Error('duplicate provenance key id');
  return keys;
}

export function verifySignature(bytes: Buffer, signature: Buffer, keys: readonly ProvenanceKey[]): { ok: true; kid: string } | { ok: false; reason: string } {
  let parsed: { alg?: unknown; kid?: unknown; sig?: unknown } | null;
  try {
    parsed = JSON.parse(signature.toString('utf8'));
  } catch {
    return { ok: false, reason: 'the signature file is not valid JSON' };
  }
  if (parsed?.alg !== 'ed25519' || typeof parsed.kid !== 'string' || typeof parsed.sig !== 'string') return { ok: false, reason: 'the signature file is malformed' };
  const key = keys.find((k) => k.kid === parsed.kid);
  if (!key) return { ok: false, reason: `the build is signed by key "${KID.test(parsed.kid) ? parsed.kid : '?'}", which is not in LUXEL_PROVENANCE_KEYS` };
  const sig = Buffer.from(parsed.sig, 'base64url');
  return sig.length === 64 && edVerify(null, bytes, key.key, sig) ? { ok: true, kid: key.kid } : { ok: false, reason: 'the provenance signature does not verify' };
}

type TreeReason = 'ancestor' | 'entry-type' | 'git' | 'symlink' | 'filename' | 'pnp' | 'writable-tree' | 'writable-resolution-path' | 'global-resolution';

class TreeError extends Error {
  constructor(readonly reason: TreeReason, message: string) {
    super(message);
  }
}

interface Refusal {
  code: 'LUXEL-S001' | 'LUXEL-S002' | 'LUXEL-S006' | 'LUXEL-S007' | 'LUXEL-S010' | 'LUXEL-S060' | 'LUXEL-S061' | 'LUXEL-S062' | 'LUXEL-S065' | 'LUXEL-S099';
  params?: { reason?: TreeReason | 'exec-argv' | 'node-options' | 'node-environment' | 'npmrc' | 'npm-node-options' | 'provenance-level' | 'sigusr1' | 'unreadable'; count?: number; var?: 'LUXEL_VIEW_KEYS' | 'LUXEL_HOSTS' | 'LUXEL_PROVENANCE_KEYS'; ref?: string };
}

interface CheckedTree {
  problems: string[];
  provenance?: Provenance;
  digest?: string;
  refusal?: Refusal;
}

function* ancestors(dir: string): Iterable<string> {
  for (let parent = dirname(dir); parent !== dir; parent = dirname(dir)) {
    yield parent;
    dir = parent;
  }
}

function writable(path: string): boolean {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EACCES' && code !== 'EPERM' && code !== 'EROFS' && code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
    return false;
  }
}

function standalone(root: string, service: boolean): void {
  const parents = [...ancestors(root)];
  for (const parent of parents) {
    const modules = lstatSync(join(parent, 'node_modules'), { throwIfNoEntry: false });
    if (modules?.isDirectory() || modules?.isSymbolicLink() || lstatSync(join(parent, 'package.json'), { throwIfNoEntry: false })) {
      throw new TreeError('ancestor', `ancestor has node_modules or package.json: ${parent}`);
    }
  }
  if (service && parents.some(writable)) throw new TreeError('writable-resolution-path', 'an app ancestor is writable');
}

function utf8(bytes: Buffer): string {
  const name = bytes.toString('utf8');
  if (!Buffer.from(name).equals(bytes)) throw new TreeError('filename', 'a name does not round trip through UTF-8');
  return name;
}

const posix = (path: string): string => path.split(sep).join('/');

function linkTarget(root: string, path: string, target: string): string {
  const refused = () => new TreeError('symlink', `invalid or external symlink: ${posix(relative(root, path))}`);
  const parts = (value: string): string[] => posix(value).split('/');
  const rootPrefix = root.endsWith(sep) ? root : root + sep;
  const follow = (dir: string, value: string, depth: number): string => {
    if (depth > 40) throw refused();
    if (isAbsolute(value)) {
      if (value === root) return root;
      if (!value.startsWith(rootPrefix)) throw refused();
      dir = root;
      value = value.slice(rootPrefix.length);
    }
    for (const name of parts(value)) {
      if (name === '' || name === '.') continue;
      if (name === '..') {
        if (dir === root) throw refused();
        dir = dirname(dir);
        continue;
      }
      const next = join(dir, name);
      if (name === '.git' || excluded.has(posix(relative(root, next)))) throw refused();
      const entry = lstatSync(next, { throwIfNoEntry: false });
      if (!entry) throw refused();
      dir = entry.isSymbolicLink() ? follow(dir, utf8(readlinkSync(next, { encoding: 'buffer' })), depth + 1) : next;
    }
    return dir;
  };
  const result = follow(dirname(path), target, 1);
  // Confirm kernel resolution too, including trailing slashes and non-directory path components.
  try {
    if (realpathSync.native(path) === result) return result;
  } catch {
    // Broken links and cycles have no target in the signed tree.
  }
  throw refused();
}

/** One physical walk, keyed by install path. Links record their spelling and resolved target. */
export function snapshotTree(dir: string, service = false): Record<string, string> {
  const root = realpathSync.native(dir);
  standalone(root, service);
  const entries = new Map<string, string>();
  const visit = (path: string, key: string): void => {
    const entry = lstatSync(path);
    if (key.split('/').at(-1) === '.git') throw new TreeError('git', `.git entry refused: ${key}`);
    if (key === '.pnp.cjs' || key === '.pnp.js' || key === '.pnp.loader.mjs') throw new TreeError('pnp', `Yarn Plug'n'Play entry refused: ${key}`);
    if (service && !entry.isSymbolicLink() && writable(path)) throw new TreeError('writable-tree', 'an app tree entry is writable');
    if (excluded.has(key)) {
      if (!entry.isFile()) throw new TreeError('entry-type', `signature entry must be a regular file: ${key}`);
      return;
    }
    if (entry.isDirectory()) {
      if (key) entries.set(key, 'directory');
      for (const nameBytes of readdirSync(path, { encoding: 'buffer' })) {
        const name = utf8(nameBytes);
        visit(join(path, name), key ? `${key}/${name}` : name);
      }
    } else if (entry.isFile()) {
      entries.set(key, sha256(readFileSync(path)));
    } else if (entry.isSymbolicLink()) {
      const target = utf8(readlinkSync(path, { encoding: 'buffer' }));
      const real = linkTarget(root, path, target);
      entries.set(key, JSON.stringify(['link', target, posix(relative(root, real))]));
    } else {
      throw new TreeError('entry-type', `unsupported tree entry: ${key}`);
    }
  };
  visit(root, '');
  return Object.fromEntries(entries);
}

const installed = (file: string): boolean => file.split('/').includes('node_modules');

/** Verify before any gateway or application module is loaded. Diagnostics are only for the trusted CLI. */
export function inspectTree(dir: string, keys: readonly ProvenanceKey[], service = false): CheckedTree {
  let current: Record<string, string>;
  try {
    dir = realpathSync.native(dir);
    current = snapshotTree(dir, service);
  } catch (error) {
    const reason = error instanceof TreeError ? error.reason : 'entry-type';
    return { problems: [error instanceof TreeError ? error.message : 'cannot read the app tree'], refusal: { code: 'LUXEL-S061', params: { reason } } };
  }
  const unsigned = (message: string): CheckedTree => ({ problems: [message], refusal: { code: 'LUXEL-S060' } });
  let bytes: Buffer;
  let signature: Buffer;
  try {
    bytes = readFileSync(join(dir, PROVENANCE_FILE));
    signature = readFileSync(join(dir, SIGNATURE_FILE));
  } catch {
    return unsigned('the build has no signed provenance (run `luxel sign`)');
  }
  const result = verifySignature(bytes, signature, keys);
  if (!result.ok) return unsigned(result.reason);

  let provenance: Provenance;
  try {
    provenance = JSON.parse(bytes.toString('utf8')) as Provenance;
  } catch {
    return unsigned('the provenance is not valid JSON');
  }
  if (provenance?.format !== 'luxel-provenance/2' || !provenance.files || !provenance.served || !provenance.server ||
      !provenance.tree || typeof provenance.tree !== 'object' || Array.isArray(provenance.tree)) {
    return unsigned('unknown provenance format');
  }

  const app: string[] = [];
  const deps: string[] = [];
  const difference = (file: string, change: string) => {
    const dependency = installed(file);
    const build = Object.hasOwn(provenance.files, file) || /^(?:assets|pages|manifests)\//.test(file);
    const kind = dependency ? 'dependency' : build ? 'build' : Object.hasOwn(provenance.server, file) ? 'server' : 'app';
    (dependency ? deps : app).push(`${kind} file ${change}: ${file}`);
  };
  for (const [file, value] of Object.entries(provenance.tree)) {
    if (!Object.hasOwn(current, file)) difference(file, 'missing');
    else if (current[file] !== value) difference(file, 'changed');
  }
  for (const file of Object.keys(current).sort()) if (!Object.hasOwn(provenance.tree, file)) difference(file, 'added');

  const digest = createHash('sha256').update(bytes).digest('hex');
  const refusal = app.length ? { code: 'LUXEL-S061', params: { count: app.length } } as const
    : deps.length ? { code: 'LUXEL-S062', params: { count: deps.length } } as const : undefined;
  return { problems: [...app, ...deps], provenance, digest, ...(refusal ? { refusal } : {}) };
}

const unsafeFlags = new Set([
  '-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions',
  '--preserve-symlinks', '--preserve-symlinks-main', '--experimental-vm-modules', '--experimental-policy',
  '--policy-integrity', '--experimental-default-type', '--experimental-detect-module', '--no-experimental-detect-module',
  '--detect-module', '--no-detect-module', '--require-module', '--no-require-module',
  '--experimental-require-module', '--no-experimental-require-module', '--config-file', '--default-config-file',
  '--experimental-config-file', '--experimental-default-config-file', '--env-file', '--env-file-if-exists',
  '--debug-port', '--experimental-inspector-network-resource', '--snapshot-blob', '--experimental-network-imports',
  '--openssl-config', '--openssl-shared-config', '-e', '--eval', '-p', '--print',
]);

function nodeFlag(option: string): string {
  return (option.split('=', 1)[0] ?? '').replaceAll('_', '-');
}

function unsafeFlag(flag: string): boolean {
  return unsafeFlags.has(flag) || flag.startsWith('--inspect');
}

function hasNodeOptions(file: string): boolean {
  if (!lstatSync(file, { throwIfNoEntry: false })) return false;
  // Refuse unreadable or special config files without trying to read from them.
  if (!statSync(file).isFile()) return true;
  return /^\s*(?:node-options|"node-options"|'node-options')(?:\[\])?[^\S\r\n]*(?:=|$)/im.test(readFileSync(file, 'utf8'));
}

function npmConfigs(root: string, home: string, env: NodeJS.ProcessEnv): Set<string> {
  const nodePrefix = dirname(dirname(process.execPath));
  const configs = new Set([root, ...ancestors(root), home].map((path) => join(path, '.npmrc')));
  configs.add(join(nodePrefix, 'etc/npmrc'));
  configs.add(join(nodePrefix, 'lib/node_modules/npm/npmrc'));
  // Distribution packages may install npm separately from Node. Find npm's builtin config
  // without invoking npm or importing any of its code.
  for (const path of (env['PATH'] ?? '').split(delimiter).filter(Boolean)) {
    const bin = join(path, 'npm');
    try {
      const script = realpathSync.native(bin);
      if (basename(script) === 'npm-cli.js') configs.add(join(dirname(dirname(script)), 'npmrc'));
    } catch {
      // A PATH directory need not contain npm.
    }
  }
  for (const [name, value] of Object.entries(env)) {
    if (!value) continue;
    switch (name.toLowerCase()) {
      case 'npm_config_userconfig':
      case 'npm_config_globalconfig':
        configs.add(resolve(value));
        break;
      case 'prefix':
      case 'npm_config_prefix':
        configs.add(resolve(value, 'etc/npmrc'));
        break;
    }
  }
  return configs;
}

const unsafeEnv = new Set([
  'NODE_COMPILE_CACHE', 'NODE_COMPILE_CACHE_PORTABLE', 'NODE_PRESERVE_SYMLINKS', 'NODE_REPL_EXTERNAL_MODULE',
  'OPENSSL_CONF', 'OPENSSL_CONF_INCLUDE', 'OPENSSL_MODULES', 'OPENSSL_ENGINES',
  'LD_PRELOAD', 'LD_LIBRARY_PATH', 'LD_AUDIT',
]);

export function startEnvironment(root: string): Refusal | undefined {
  const env = process.env;
  const nodeOptions = (env['NODE_OPTIONS']?.match(/(?:[^\s"]+|"(?:\\.|[^"\\])*")+/g) ?? [])
    .map((arg) => nodeFlag(arg.replace(/"((?:\\.|[^"\\])*)"/g, (_, part: string) => part.replace(/\\(.)/g, '$1'))));
  const execFlags = process.execArgv.map(nodeFlag);
  if (execFlags.some(unsafeFlag)) return { code: 'LUXEL-S065', params: { reason: 'exec-argv' } };
  if (nodeOptions.some(unsafeFlag)) return { code: 'LUXEL-S065', params: { reason: 'node-options' } };
  if (Object.keys(env).some((name) => unsafeEnv.has(name) || name.startsWith('DYLD_'))) {
    return { code: 'LUXEL-S065', params: { reason: 'node-environment' } };
  }
  if (Object.keys(env).some((name) => name.toLowerCase() === 'npm_config_node_options')) {
    return { code: 'LUXEL-S065', params: { reason: 'npm-node-options' } };
  }
  if (process.allowedNodeEnvironmentFlags.has('--disable-sigusr1')) {
    const sigusr1 = [...nodeOptions, ...execFlags].filter((flag) => flag === '--disable-sigusr1' || flag === '--no-disable-sigusr1').at(-1);
    if (sigusr1 !== '--disable-sigusr1') return { code: 'LUXEL-S065', params: { reason: 'sigusr1' } };
  }
  const home = homedir();
  try {
    if ([...npmConfigs(root, home, env)].some(hasNodeOptions)) return { code: 'LUXEL-S065', params: { reason: 'npmrc' } };
  } catch {
    return { code: 'LUXEL-S065', params: { reason: 'npmrc' } };
  }
  try {
    const local = new Set([root, ...ancestors(root)].map((dir) => join(dir, 'node_modules')));
    const search = createRequire(join(root, 'package.json')).resolve.paths('@luxel-framework/gateway') ?? [];
    const prefix = dirname(dirname(process.execPath));
    const global = new Set([...search.filter((dir) => !local.has(dir)),
      join(home, '.node_modules'), join(home, '.node_libraries'), join(prefix, 'lib/node')]);
    if (env['NODE_PATH'] || [...global].some((path) => {
      const entry = lstatSync(path, { throwIfNoEntry: false });
      return entry && (!statSync(path).isDirectory() || writable(path) || readdirSync(path).length > 0);
    })) return { code: 'LUXEL-S061', params: { reason: 'global-resolution' } };
    if (writable(home)) return { code: 'LUXEL-S061', params: { reason: 'writable-resolution-path' } };
  } catch {
    return { code: 'LUXEL-S061', params: { reason: 'global-resolution' } };
  }
  return undefined;
}

export function verifiesAtStart(): boolean {
  return process.env['LUXEL_ENV'] === 'production' || process.env['LUXEL_PROVENANCE_KEYS'] !== undefined;
}

function isProduction(env: NodeJS.ProcessEnv): boolean {
  return env['NODE_ENV'] === 'production' || env['LUXEL_ENV'] === 'production';
}

export const PROVENANCE_LEVEL_LABELS = ['strict', 'off', 'off (forced)'] as const;
export type ProvenanceLevel = (typeof PROVENANCE_LEVEL_LABELS)[number];

export function provenanceLevel(env = process.env): ProvenanceLevel | Refusal {
  const level = env['LUXEL_PROVENANCE_LEVEL'] ?? 'strict';
  if (level === 'strict') return level;
  if (level === 'off') {
    if (!isProduction(env)) return level;
    if (env['LUXEL_PROVENANCE_FORCE_OFF'] === '1') return 'off (forced)';
  }
  return { code: 'LUXEL-S065', params: { reason: 'provenance-level' } };
}

export function deployedAtStart(): boolean {
  return isProduction(process.env) || process.env['LUXEL_PROVENANCE_KEYS'] !== undefined;
}

/** Check physical entry names without following links or reading file contents. */
export function checkGit(root: string): Refusal | undefined {
  const git = Buffer.from('.git');
  const separator = Buffer.from(sep);
  const pending = [Buffer.from(root)];
  try {
    for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
      for (const entry of readdirSync(dir, { withFileTypes: true, encoding: 'buffer' })) {
        if (entry.name.equals(git)) return { code: 'LUXEL-S061', params: { reason: 'git' } };
        // Keep raw names so a directory whose name is not UTF-8 cannot hide a .git entry.
        if (entry.isDirectory()) pending.push(Buffer.concat([dir, separator, entry.name]));
      }
    }
  } catch {
    return { code: 'LUXEL-S061', params: { reason: 'entry-type' } };
  }
  return undefined;
}

interface BootstrapCheck {
  path: string;
  level: ProvenanceLevel;
  checked?: CheckedTree;
}

let bootstrapEntry: BootstrapCheck | undefined;

/** Pass the successful bootstrap check once, bound to the canonical config path. */
export function takeBootstrapCheck(path: string): BootstrapCheck | undefined {
  if (bootstrapEntry?.path !== path) return undefined;
  const entry = bootstrapEntry;
  bootstrapEntry = undefined;
  return entry;
}

const labels: Record<Refusal['code'], string> = {
  'LUXEL-S001': 'env-invalid', 'LUXEL-S002': 'env-required-in-production',
  'LUXEL-S006': 'dev-session-file-set', 'LUXEL-S007': 'signing-key-in-host-env',
  'LUXEL-S010': 'config-unreadable', 'LUXEL-S060': 'provenance-signature',
  'LUXEL-S061': 'provenance-build-files', 'LUXEL-S062': 'provenance-dependencies', 'LUXEL-S065': 'provenance-start-environment',
  'LUXEL-S099': 'start-failed',
};

/** Print only a refusal already formatted from framework codes and allowlisted fields. */
export function exitWithStartFailure(message: string): never {
  console.error(`luxel-host: not starting: ${message}`);
  process.exit(1);
}

function refuse(...refusals: Refusal[]): never {
  const output = refusals.map(({ code, params }) =>
    [`${code} (${labels[code]})`, ...Object.entries(params ?? {}).map(([name, value]) => `${name}=${value}`)].join(' '));
  return exitWithStartFailure(`${output.join('; ')}; see docs/guide/reference/start-up-codes.md`);
}

function bootstrap(configPath: string, flag = process.argv[3]): BootstrapCheck {
  if (process.env['LUXEL_SIGNING_KEY'] !== undefined) refuse({ code: 'LUXEL-S007' });
  const level = provenanceLevel();
  if (typeof level !== 'string') refuse(level);
  // The development session file belongs to `luxel dev`. Report it even when production settings are missing.
  const refusals: Refusal[] = [];
  if (flag !== '--check' && process.env['LUXEL_DEV_SESSION_FILE']) refusals.push({ code: 'LUXEL-S006' });
  if (!deployedAtStart()) {
    if (refusals.length) refuse(...refusals);
    return { path: configPath, level };
  }

  let root: string;
  try {
    root = realpathSync.native(dirname(resolve(configPath)));
  } catch {
    refuse({ code: 'LUXEL-S010', params: { reason: 'unreadable' } });
  }
  const git = checkGit(root);
  if (git) refuse(git);
  const path = join(root, basename(configPath));

  if (process.env['LUXEL_ENV'] === 'production') {
    const missing = (['LUXEL_VIEW_KEYS', 'LUXEL_HOSTS', 'LUXEL_PROVENANCE_KEYS'] as const)
      .filter((name) => !process.env[name] && (name !== 'LUXEL_PROVENANCE_KEYS' || level === 'strict'))
      .map((name): Refusal => ({ code: 'LUXEL-S002', params: { var: name } }));
    refusals.push(...missing);
  }
  if (refusals.length) refuse(...refusals);
  if (level !== 'strict' || !verifiesAtStart()) return { path, level };

  let keys: ProvenanceKey[];
  try {
    keys = parseProvenanceKeys(process.env['LUXEL_PROVENANCE_KEYS']);
  } catch {
    refuse({ code: 'LUXEL-S001', params: { var: 'LUXEL_PROVENANCE_KEYS' } });
  }
  const startup = startEnvironment(root);
  if (startup) refuse(startup);
  const checked = inspectTree(root, keys, true);
  if (checked.refusal) refuse(checked.refusal);
  return { path, level, checked };
}

async function main(): Promise<void> {
  const [configPath, flag] = process.argv.slice(2);
  if (!configPath) {
    console.error('usage: luxel-host <config.json> [--check]');
    process.exit(2);
  }
  try {
    bootstrapEntry = bootstrap(configPath);
    const { path, level } = bootstrapEntry;
    const { launch } = await import('./host-cli.js');
    await launch(path, flag, level);
  } catch {
    refuse({ code: 'LUXEL-S099', params: { ref: `e-${randomBytes(8).toString('hex')}` } });
  } finally {
    bootstrapEntry = undefined;
  }
}

// import.meta.main was added after the minimum supported Node version.
function isEntry(): boolean {
  if (import.meta.main !== undefined) return import.meta.main;
  try {
    return process.argv[1] !== undefined && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntry()) void main();

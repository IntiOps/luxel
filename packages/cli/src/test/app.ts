// `luxel test` (Sprint 12.3, ADR-061 §5): where the built app is, and whether its build is the one
// the sources describe. The harness never compiles: a screen test reads the compiled view, so a
// build that is missing or older than a source file is refused, with the file named.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

/** A refusal or a failed lookup of the screen-test harness. `status`: the HTTP status, when the host answered one. */
export class ScreenTestError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ScreenTestError';
  }
}

/** Set by `luxel test` for the test processes it starts: the app's directory, already checked against its build. */
export const ROOT_VARIABLE = 'LUXEL_TEST_ROOT';
/** Set by `luxel test --mutate-bindings`: `<view id>/<zone id>`, the zone taken out of the page model's view. */
export const REMOVE_VARIABLE = 'LUXEL_TEST_REMOVE_ZONE';

/** The harness exists for tests only: it makes a key and can open sessions. Never in production. */
export function refuseProduction(env: NodeJS.ProcessEnv = process.env): void {
  if (env['LUXEL_ENV'] === 'production') {
    throw new ScreenTestError('LUXEL_ENV=production: luxel test does not run in production (it makes its own view key and can open a session for any user of the app). Unset LUXEL_ENV, or set it to test.');
  }
}

export interface Build {
  /** The app's directory (where luxel.config.ts is). */
  root: string;
  /** The build's output directory (where luxel.config.json is): the root, or its dist/. */
  out: string;
  /** luxel.config.json, as luxel-host takes it. */
  configPath: string;
}

/** The build of the app at `root` (its output directory is the root or dist/, as for `luxel check`), or null. */
export function findBuild(root: string): Build | null {
  const out = [root, join(root, 'dist')].find((dir) => existsSync(join(dir, 'luxel.config.json')) && existsSync(join(dir, '.luxel', 'build.json')));
  return out ? { root, out, configPath: join(out, 'luxel.config.json') } : null;
}

const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist']);
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

/**
 * Why the build of `root` cannot be tested, or null: no build, or a file of the app changed after
 * it. What counts as a source: every file under the root except the build's own outputs, node_modules,
 * dist/, directories whose name starts with a dot, the top-level tests/ directory, `*.test.*` files
 * and Markdown. The comparison is by modification time against `.luxel/build.json` (the last file a
 * build writes about itself); it is a guard against a forgotten build, not a content check.
 */
export function buildProblem(root: string): string | null {
  const build = findBuild(root);
  if (!build) return `no build found in ${root} (run \`luxel build\` first: luxel test does not compile)`;
  const record = join(build.out, '.luxel', 'build.json');
  const builtAt = statSync(record).mtimeMs;
  let outputs: Set<string>;
  try {
    outputs = new Set(Object.keys((JSON.parse(readFileSync(record, 'utf8')) as { files: Record<string, string> }).files).map((file) => resolve(build.out, file)));
  } catch {
    return `${relative(root, record)} is not readable as a build record (run \`luxel build\` again)`;
  }
  const newer: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || SKIPPED_DIRECTORIES.has(entry.name) || (dir === root && entry.name === 'tests')) continue;
        walk(path);
      } else if (entry.isFile() && !outputs.has(path) && !TEST_FILE.test(entry.name) && !entry.name.endsWith('.md') && statSync(path).mtimeMs > builtAt) {
        newer.push(relative(root, path).split(sep).join('/'));
      }
    }
  };
  walk(root);
  if (newer.length === 0) return null;
  const shown = newer.slice(0, 5).join(', ');
  return `the build is older than ${newer.length === 1 ? 'a source file' : `${newer.length} source files`} (${shown}${newer.length > 5 ? ', …' : ''}): run \`luxel build\` again (luxel test does not compile)`;
}

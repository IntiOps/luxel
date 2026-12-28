// A consumer program written for 0.5.0: the host's types (docs/guide/server.md, production.md and the starter's
// server/bindings.mjs, typed): the bindings an app gives luxel-host, a custom start script, and a script that
// consumes the result of `buildApp`. The 0.5.0 release notes say that `brotli` of a module of that result is
// `number | undefined` again and tell a program to handle `undefined`: this program does, where it reads the
// field and where it builds a module's record by hand, with and without it.
// FROZEN: never edited to follow a later version (tests/types-compat/README.md).
import { type Bindings, buildApp, createMemorySessionStore, type HostConfig, readHostConfig, renderBootPage, startHost } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';

export const sessionStore = createMemorySessionStore();
export const eventStore = createMemoryEventStore({});

export const bindings: Bindings = {
  sessionStore,
};

export async function start(configPath: string, port: number): Promise<() => Promise<void>> {
  const host = await startHost(configPath, port, '127.0.0.1');
  return () => host.close();
}

// The built app, as a script that inspects it sees it (the type has no exported name: it is the result of buildApp).
type Built = Awaited<ReturnType<typeof buildApp>>;
type Module = Built['modules'] extends Map<string, infer M> ? M : never;

export function built(path: string): Built {
  const { config, dir } = readHostConfig(path);
  return buildApp(config, dir);
}

export function moduleUrls(app: Built): string[] {
  return [...app.modules.values()].map((m: Module) => `${m.name} ${m.url} ${m.integrity} ${m.provides.length}`);
}

// ── A size report: the compressed bytes of the runtime modules of a built app, where they are known ───
const kilobytes = (bytes: number): string => `${(bytes / 1024).toFixed(2)} kB`;

export function compressedSizes(app: Built): Record<string, number> {
  const sizes: Record<string, number> = {};
  for (const m of app.modules.values()) {
    if (m.brotli !== undefined) sizes[m.name] = m.brotli;
  }
  return sizes;
}

export function report(app: Built): string[] {
  return [...app.modules.values()].map((m) => `${m.name} ${m.brotli === undefined ? 'size not known' : kilobytes(m.brotli)}`);
}

export const totalCompressed = (app: Built): number => [...app.modules.values()].reduce((sum, m) => sum + (m.brotli ?? 0), 0);

/** A test double for one runtime module, with the compressed size `buildApp` sets. */
export function fakeModule(name: string): Module {
  return { name, url: `/_luxel/runtime/${name}.js`, integrity: 'sha384-AAAA', provides: [], brotli: 372 };
}

/** The same, written by hand without the size: accepted again since 0.5.0. */
export function fakeModuleWithoutSize(name: string): Module {
  return { name, url: `/_luxel/runtime/${name}.js`, integrity: 'sha384-AAAA', provides: [] };
}

export function page(app: Built, config: HostConfig, viewId: string): number {
  return renderBootPage(app, config, viewId, 'default').html.length;
}

export const config = (path: string): HostConfig => readHostConfig(path).config;

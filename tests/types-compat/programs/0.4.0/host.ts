// A consumer program written for 0.4.0: the host's types (docs/guide/server.md, production.md and the starter's
// server/bindings.mjs, typed): the bindings an app gives luxel-host, and a custom start script that builds the
// app and renders a page. FROZEN: never edited to follow a later version (tests/types-compat/README.md).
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

export function moduleUrls(app: Built): string[] {
  return [...app.modules.values()].map((m: Module) => `${m.name} ${m.url} ${m.integrity} ${m.provides.length}`);
}

/** A test double for one runtime module, with every member the 0.4.0 type has (`brotli`: the module's compressed size). */
export function fakeModule(name: string): Module {
  return { name, url: `/_luxel/runtime/${name}.js`, integrity: 'sha384-AAAA', provides: [], brotli: 368 };
}

export function page(app: Built, config: HostConfig, viewId: string): number {
  return renderBootPage(app, config, viewId, 'default').html.length;
}

export const config = (path: string): HostConfig => readHostConfig(path).config;

export function built(path: string): Built {
  const { config: read, dir } = readHostConfig(path);
  return buildApp(read, dir);
}

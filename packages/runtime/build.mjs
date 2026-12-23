// Builds the universal runtime modules (decision 15) and measures them.
//
//   dist/luxel-core.<sha256:12>.js      core + resume + transport + DOM renderer (every page)
//   dist/luxel-canvas.<sha256:12>.js    Luxel Visual + render.canvas@1 grammar (Visual pages)
//   dist/luxel-bridge.<sha256:12>.js    semantic bridge (Visual, accessible profile)
//   dist/luxel-dynamic.<sha256:12>.js   dynamic projection (pages not filled by the server)
//   dist/luxel-collection.<sha256:12>.js the DOM side of zone.collection (views with a collection)
//   dist/luxel-forms.<sha256:12>.js      select options (views with a select input; Sprint 7)
//   dist/luxel-numeric.<sha256:12>.js    number and number-list slots (views with a number zone; Sprint 7)
//   dist/luxel-poll.<sha256:12>.js       presses a view's hidden refresh action every N ms (Sprint 8)
//   dist/luxel-styles.<sha256:12>.js     applies the rest of a page's CSS without blocking its paint (Sprint 8)
//   dist/runtime-manifest.json          { protocol, modules: { <name>: { file, sha256, integrity,
//                                         bytes, brotli, provides } }, renderers, profiles,
//                                         components: [...] }
//
// Every module is an ES module the page loads with <script type="module" integrity> or the core
// imports on demand as "luxel:<name>" (the host's import map gives URL and integrity). Modules
// never import each other at run time: the core passes what a module needs.
//
// Decision 7: the build reads only this package's sources and @luxel-framework/protocol. It takes no input
// from any app, so every module has the same hash for every app
// (tests/conformance/structure.test.mjs checks it, module by module).
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants as zlib, gzipSync } from 'node:zlib';
import { build as esbuild } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));

const common = {
  bundle: true,
  minify: true,
  write: false,
  platform: 'browser',
  target: 'es2022',
  legalComments: 'none',
  charset: 'utf8',
  // Sprint 11: the protocol's refusal reasons fold to "" in the shipped modules (the runtime reports
  // only that an answer was refused); every refusal stays (packages/protocol/src/wire.ts, TERSE).
  define: { 'globalThis.__LUXEL_TERSE__': 'true' },
  // Paths are relative to this package, so the output never embeds where it was built.
  absWorkingDir: here,
  logLevel: 'silent',
};

const brotli = (buffer) => brotliCompressSync(buffer, { params: { [zlib.BROTLI_PARAM_QUALITY]: 11 } }).length;

/** Marks matching imports external, so a part is measured without its neighbours. */
const external = (patterns) => ({
  name: 'external',
  setup(b) {
    b.onResolve({ filter: /.*/ }, (args) => {
      if (args.kind === 'entry-point') return undefined;
      return patterns.some((p) => p.test(args.path)) ? { path: args.path, external: true } : undefined;
    });
  },
});

/** The modules, in load order. `luxel:*` specifiers stay as they are (the import map resolves them). */
// `provides`: the capabilities each module brings, in the versions it implements. The host
// negotiates every manifest against the modules it loads for a page (decision 4, ADR-016).
const zone = (kind) => ({ name: `zone.${kind}`, version: '1.0.0' });
export const MODULES = [
  {
    name: 'core',
    entry: 'src/boot.ts',
    provides: [...['text', 'money', 'input', 'action', 'status'].map(zone), { name: 'render.dom', version: '1.0.0' }, { name: 'projection.slots', version: '1.0.0' }],
  },
  { name: 'collection', entry: 'src/modules/collection.ts', provides: [zone('collection')] },
  { name: 'forms', entry: 'src/modules/forms.ts', provides: [{ name: 'input.select', version: '1.0.0' }] },
  { name: 'numeric', entry: 'src/modules/numeric.ts', provides: [zone('number')] },
  { name: 'canvas', entry: 'src/modules/canvas.ts', provides: [{ name: 'render.canvas', version: '1.0.0' }, zone('collection')] },
  { name: 'bridge', entry: 'src/modules/bridge.ts', provides: [{ name: 'a11y.semantic-bridge', version: '1.0.0' }] },
  { name: 'dynamic', entry: 'src/modules/dynamic.ts', provides: [{ name: 'projection.dynamic', version: '1.0.0' }] },
  // Sprint 8 (Scenario B): presses a view's hidden refresh action every N ms; nothing else.
  { name: 'poll', entry: 'src/modules/poll.ts', provides: [{ name: 'refresh.poll', version: '1.0.0' }] },
  // Sprint 8 (critical CSS): applies the rest of a page's CSS without blocking its paint.
  { name: 'styles', entry: 'src/modules/styles.ts', provides: [{ name: 'css.deferred', version: '1.0.0' }] },
  // ADR-072 (0.3.0): reads an answer that arrives in parts. The core's transport asks for it on the first
  // such answer; it brings no capability and is never negotiated.
  { name: 'late', entry: 'src/modules/late.ts', provides: [] },
];

/**
 * How a page's modules follow from its variant and manifest (decision 15), as data the host reads
 * (it holds no renderer names): per renderer (the page's data-luxel-renderer), its capability, its
 * module, the modules that add a zone kind for it, and what a page not filled by the server needs;
 * per profile, its module.
 */
export const RENDERERS = {
  // `pending` (0.4.0, ADR-073): a page this renderer resumes may arrive with the pending values of its load still
  // to come (the generated button and status element are its markup); any other renderer gets a whole document.
  dom: { capability: 'render.dom', module: 'core', zones: { collection: 'collection', number: 'numeric' }, inputs: { select: 'forms' }, unfilled: 'dynamic', capabilities: { 'refresh.poll': 'poll' }, pending: true },
  visual: { capability: 'render.canvas', module: 'canvas', zones: {} },
};
export const PROFILES = { accessible: { module: 'bridge' } };
/** 0.3.0 (ADR-072): the module the transport asks for on the first answer in parts; mapped for a view with a read event. */
export const PARTS = 'late';

// Parts measured alone (informative, for the report): each without its neighbours.
const PROTOCOL_CORE = /^\.\.?\/(schema|grammar|extension|messages|validate|version|wire)\.js$/;
const COMPONENTS = [
  { name: 'core (context, runtime, boot)', entry: 'src/boot-start.ts', external: [/@luxel-framework\/protocol/, /transport\//] },
  { name: 'transport', entry: 'src/transport/http.ts', external: [/@luxel-framework\/protocol/, /core\//] },
  { name: 'renderer-dom (resume)', entry: 'src/renderers/dom.ts', external: [/@luxel-framework\/protocol/, /core\//] },
  { name: 'protocol (what core uses)', entry: 'src/boot.ts', external: [/\.\/(boot-start|core|transport|renderers)\//, /^\.\/boot-start/, /renderers\/dom/] },
  { name: 'renderer-canvas', entry: 'src/renderers/visual/index.ts', external: [/@luxel-framework\/protocol/, /core\//, /bridge/] },
  { name: 'ext render.canvas@1 (grammar)', entry: '../protocol/src/ext/render-canvas.ts', external: [PROTOCOL_CORE] },
  { name: 'semantic-bridge', entry: 'src/renderers/visual/bridge.ts', external: [/@luxel-framework\/protocol/, /core\//, /geometry/] },
  { name: 'dynamic projection', entry: 'src/modules/dynamic.ts', external: [] },
  { name: 'collection (DOM)', entry: 'src/modules/collection.ts', external: [] },
  { name: 'forms (DOM)', entry: 'src/modules/forms.ts', external: [] },
  { name: 'numeric (DOM)', entry: 'src/modules/numeric.ts', external: [] },
  { name: 'poll (DOM)', entry: 'src/modules/poll.ts', external: [] },
  { name: 'styles (DOM)', entry: 'src/modules/styles.ts', external: [] },
];

const LUXEL = { name: 'luxel-specifiers', setup: (b) => b.onResolve({ filter: /^luxel:/ }, (args) => ({ path: args.path, external: true })) };

async function bundle(module) {
  const result = await esbuild({ ...common, entryPoints: [join(here, module.entry)], format: 'esm', plugins: [LUXEL] });
  const code = Buffer.from(result.outputFiles[0].contents);
  const sha256 = createHash('sha256').update(code).digest('hex');
  return {
    code,
    info: {
      file: `luxel-${module.name}.${sha256.slice(0, 12)}.js`,
      sha256,
      integrity: `sha256-${createHash('sha256').update(code).digest('base64')}`,
      bytes: code.length,
      brotli: brotli(code),
      provides: module.provides,
    },
  };
}

export async function bundleRuntime({ outDir = join(here, 'dist'), write = true } = {}) {
  const protocol = JSON.parse(readFileSync(join(here, '..', 'protocol', 'package.json'), 'utf8')).version;
  const outputs = [];
  for (const module of MODULES) outputs.push({ module, ...(await bundle(module)) });
  const components = [];
  for (const part of COMPONENTS) {
    const out = await esbuild({ ...common, entryPoints: [join(here, part.entry)], format: 'esm', plugins: [LUXEL, external(part.external)] });
    const bytes = Buffer.from(out.outputFiles[0].contents);
    components.push({ name: part.name, bytes: bytes.length, brotli: brotli(bytes) });
  }
  const manifest = { protocol, modules: Object.fromEntries(outputs.map((o) => [o.module.name, o.info])), renderers: RENDERERS, profiles: PROFILES, parts: PARTS, components };
  if (write) {
    mkdirSync(outDir, { recursive: true });
    const keep = new Set(outputs.map((o) => o.info.file));
    for (const old of readdirSync(outDir)) if (/^luxel-runtime(-[a-z]+)?\.[0-9a-f]{12}\.js$|^luxel-[a-z]+\.[0-9a-f]{12}\.js$/.test(old) && !keep.has(old)) rmSync(join(outDir, old));
    for (const output of outputs) writeFileSync(join(outDir, output.info.file), output.code);
    writeFileSync(join(outDir, 'runtime-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  return { manifest, modules: outputs.map((o) => ({ name: o.module.name, info: o.info, code: o.code })) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { manifest, modules } = await bundleRuntime();
  const kib = (n) => `${(n / 1024).toFixed(2)} KiB`;
  // Sprint 12 (H-REPRO-CROSS): the gzip size is printed, never written. zlib's gzip output differs
  // between platforms (it was the only byte that differed between a Mac and a container in Sprint 11);
  // Brotli, the size the budgets use, is the same everywhere.
  const gzipOf = new Map(modules.map((m) => [m.name, gzipSync(m.code, { level: 9 }).length]));
  for (const [name, m] of Object.entries(manifest.modules)) console.log(`module ${name.padEnd(8)} ${m.file}  ${kib(m.bytes)} raw, ${kib(m.brotli)} brotli, ${kib(gzipOf.get(name))} gzip (not written)`);
  for (const c of manifest.components) console.log(`  ${c.name.padEnd(32)} ${kib(c.bytes).padStart(10)} raw  ${kib(c.brotli).padStart(10)} brotli`);
}

// Luxel project config (the lab's Scenario A + D-mini). `luxel build` reads it; nothing here
// reaches the browser.
import { defineConfig } from '@luxel-framework/compiler/config';

export default defineConfig({
  lang: 'es',
  titleSuffix: ' · Luxel',
  // Sprint 7: luxel-host formats dates and quantities (and money, in views with a language).
  locale: { lang: 'es-PE', currency: 'PEN' },
  // Sprint 7 (H-I18N-BASE): the cobranza view is also built in English, from i18n/en.json.
  i18n: { source: 'es', languages: { es: 'es-PE', en: 'en-US' }, views: { cobranza: ['en'] } },
  // The lab's tests and bench read luxel.config.json and manifests/ from the project root.
  outDir: '.',
  server: {
    bindings: '../shared/server/vsa/bindings.mjs',
    contract: 'server/contract.ts',
    // defineEvent / defineLoad (ADR-018); the build bundles them to .luxel/events.mjs.
    events: 'server/events.ts',
  },
  // Shared with every baseline (same look): see CLAUDE.md, lab rules.
  styles: ['../shared/app-template/src/styles.css'],
  messages: {
    network: 'No se pudo contactar al servidor. Revisa tu conexión e inténtalo de nuevo.',
    unexpected: 'Ocurrió un error inesperado. Vuelve a cargar la página.',
  },
  views: {
    login: { public: true, whenAuthenticated: 'secure-transfer' },
    'secure-transfer': { loginView: 'login' },
    'device-panel': { loginView: 'login', styles: ['../shared/device-panel/devices.css', 'src/styles/device-panel.css'] },
    // Sprint 7 views (inspired by the pilot application).
    guide: { loginView: 'login', styles: ['../shared/pilot/pilot.css'], variants: ['dom'] },
    // 0.2.3: agencies adds a size container query of its own (src/styles/agencies.css).
    agencies: { loginView: 'login', styles: ['../shared/pilot/pilot.css', 'src/styles/agencies.css'], variants: ['dom'] },
    cobranza: { loginView: 'login', styles: ['../shared/pilot/pilot.css'], variants: ['dom'] },
    // Sprint 8: Scenario B (polls every 5 s, like every baseline) and Scenario C.
    dashboard: { loginView: 'login', styles: ['../shared/ledger/ledger.css'], variants: ['dom'], pollMs: 5000 },
    transactions: { loginView: 'login', styles: ['../shared/ledger/ledger.css'], variants: ['dom'] },
    // Sprint 9 (H-TOMBSTONE): annul and correct movements.
    corrections: { loginView: 'login', styles: ['../shared/ledger/ledger.css'], variants: ['dom'] },
  },
  pages: {
    multi: { title: 'Transferencia y dispositivos', contexts: ['secure-transfer', 'device-panel'], loginView: 'login' },
  },
  variants: {
    // Slot projection (decision 14): the server fills the compiled template.
    dom: { renderer: 'dom', projection: 'slots' },
    visual: { renderer: 'visual', profile: 'accessible' },
    'visual-pure': { renderer: 'visual', profile: 'pure' },
  },
  home: '/dom/login',
  preload: true,
  // Verifiable policies (luxel check, ADR-020). Static ones are proven from the build; the rest
  // are reported as NOT VERIFIABLE STATICALLY.
  policies: {
    // Executable JavaScript per filled page (Brotli). 9.25 KiB (9 472 B) covers the lab's heaviest pages:
    // core + collection + a third module, 9 391 B at 0.3.0 (owner decision 2026-12-22, ADR-072
    // decision 16). The starter keeps 9.
    jsBudgetKiB: 9.25,
    maxCollectionItems: 50,
    // Sprint 7: business limits (rows of a form, options of a select, page size of a table).
    maxRows: 50,
    maxOptions: 30,
    // Sprint 8: Scenario C pages hold 50 movements (Sprint 7's agencies: 10).
    pageSize: 50,
    maxPayloadBytes: 16 * 1024,
    maxSurfaceBytes: 8 * 1024,
    allowedEvents: 'contract',
    allowedComponents: ['Text', 'Value', 'Field', 'Action', 'Status', 'Collection', 'Select', 'Chart'],
    exposure: {
      internalHosts: ['*.internal', 'db.lab.local'],
      secretEnv: ['DATABASE_URL', 'LUXEL_VIEW_KEYS'],
      serverOnly: ['luxel_accounts', 'luxel_idempotency', 'luxel_device_panels', 'luxel_device_idempotency'],
    },
    publicMaxDataClass: 'internal',
    initialTransferKiB: 30,
    scalability: { rps: 200, p95Ms: 300 },
  },
  // A UI generated at run time by the lab's stand-in agent, bound to the payments view (ADR-017).
  surfaces: {
    assistant: {
      contract: 'secure-transfer',
      title: 'Asistente de pagos',
      loginView: 'login',
      style: {
        container: 'card transfer',
        form: 'form',
        button: 'button',
        value: 'balance__value',
        valueLabel: 'balance__label',
        error: 'notice notice--error',
        success: 'notice notice--success',
        busy: 'spinner',
      },
    },
  },
});

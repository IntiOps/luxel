# LUXEL FRAMEWORK — Contexto permanente

> Aegis pasó a llamarse Luxel el 2026-12-01; los documentos históricos conservan el nombre antiguo
> (lista: `scripts/history-exceptions.txt`; tabla de nombres: `docs/migration-aegis-to-luxel.md`).

## Misión

Investigar y construir Luxel, un framework basado en la hipótesis SAVPA
(Server-Authoritative Visual Projection Architecture): la interfaz se compila
como artefacto inmutable y cacheable, la proyecta un runtime universal SIN
código específico de la aplicación y solo el servidor ejecuta la lógica de
negocio. El protocolo abierto es VSA (Visual State Atlas). Hay dos líneas de
proyección con el mismo rango: Luxel DOM (referencia) y Luxel Visual (Canvas).

El objetivo no es demostrar que Luxel gana, sino descubrir con evidencia dónde
gana, pierde o empata en velocidad y seguridad frente a React SPA, Astro,
Vanilla y HTMX.

## Estructura del repositorio

- Raíz (packages/, specs/, docs/): EL FRAMEWORK. Workspace npm propio.
- examples/: EL LABORATORIO DE COMPARACIÓN. Ya existe y tiene su propio
  workspace npm (examples/package.json). Contiene:
  - shared/: backend, datos y reglas de negocio comunes.
  - bench/: sistema de medición común. .bench-v1/: resultados históricos,
    no se modifican.
  - 01-react-spa, 02-react-astro: líneas base (v2).
  - 03-luxel: la misma app con Luxel (Luxel DOM y Luxel Visual).
  - 04-vanilla, 05-htmx: líneas base adicionales.

## Reglas del laboratorio

- Todas las implementaciones usan el MISMO backend de negocio, los mismos
  datos, las mismas reglas y los mismos controles de seguridad.
- examples/03-luxel consume packages/ como un usuario externo: sin código del
  framework copiado y sin JavaScript específico de la app.
- No rompas 01, 02 ni bench. Un cambio en shared/ o bench/ aplica a todos y
  se documenta en un ADR.
- Todas las mediciones pasan por examples/bench. Si hay que añadir métricas
  (First Visual Projection, ASEF, curva de amortización), se añaden al bench
  para todas las implementaciones, no solo para Luxel.
- Si una baseline tiene un fallo de seguridad de implementación, se corrige y
  se reporta aparte. Nunca cuenta como ventaja de Luxel.

## Protocolo de sesión (obligatorio)

1. Al empezar: lee este archivo, docs/criteria.md y el informe del último
   sprint en docs/sprints/.
2. Trabaja SOLO en el alcance del sprint indicado.
3. Al terminar: escribe docs/sprints/sprint-N-report.md con lo hecho, los
   tests ejecutados (resultados reales), las mediciones, lo pendiente y los
   riesgos.
4. Detente. No empieces el siguiente sprint sin aprobación humana.

## Reglas no negociables

- Prohibido inventar resultados, métricas o tests. Lo no medido es
  NOT MEASURED; lo no probado, NOT TESTED.
- Prohibido desactivar o saltarse tests que fallan. Se documentan.
- Los criterios de docs/criteria.md están congelados. Si uno parece injusto,
  se documenta aparte sin cambiar el veredicto.
- Nunca afirmes que Canvas, WASM u ofuscación protegen datos frente a quien
  controla el navegador. Resistir la automatización no es seguridad.
- Un contexto de ejecución es aislamiento lógico, no de seguridad.
- Nada de afirmaciones de conformidad WCAG u OWASP ni de "listo para
  producción" sin pruebas.
- Dinero siempre en enteros (céntimos). Nunca floats.
- Sin secretos en el código; claves por variables de entorno.

## Decisiones de arquitectura fijadas desde el inicio

1. El runtime no tiene singletons ni globals. API explícita:
   createRuntime(), mount(context), unmount(), dispose().
2. Todo mensaje VSA lleva viewId. Los zoneId son únicos dentro de su vista.
3. El binding de gateway y los tokens viven en el contexto. Cada contexto
   envía solo su propio token.
4. El manifiesto declara requires / optional (capacidades versionadas) y
   reserva trustDomain y dataClass. El runtime expone provides.
5. Semver separado para protocolo, runtime y manifiesto.
6. Los renderers se conectan por interfaz. El core no conoce campos de
   ningún renderer.
7. El build del runtime no puede leer ninguna entrada de una app: su hash
   debe ser idéntico para todas las apps.
   Since Sprint 6 (decision 15) this holds for EVERY runtime module: each module's build reads
   no input from any app, and each module file has the same hash in every app that loads it.
8. Gramática VSA cerrada: se rechazan campos desconocidos, no viaja HTML y
   no se admiten URLs javascript:. Los overlays se pintan siempre como texto
   (textContent / fillText).
9. Ningún dato de contexto en localStorage, sessionStorage, IndexedDB ni
   Cache Storage.
10. Sin requestAnimationFrame permanente; solo bajo demanda.
11. Operaciones por HTTP request/response; sin conexiones persistentes
    obligatorias. Único endpoint de eventos de negocio: POST /_luxel/event.
12. Seguridad de negocio en el gateway: cookie HttpOnly/Secure/SameSite,
    Origin + CSRF, viewToken HMAC-SHA256 (token de versión de vista, no de
    autenticación), idempotencia en la MISMA transacción que el cargo,
    control de stateVersion. La transferencia usa PostgreSQL; el adaptador
    en memoria es solo para tests unitarios.
13. CSP: script-src con un único hash de runtime;
    require-trusted-types-for 'script'; trusted-types 'none'.
    Since Sprint 6 (decision 15): script-src lists the hashes of the runtime modules the page
    loads, and only those; every module is universal (no app code).
14. Slot projection (decision `docs/decisions/2026-11-29-slot-projection.md`). The compiler
    turns each view into a public, hashed template (HTML for DOM, SVG for Visual), a slot map
    (one stable numeric index per hole with data) and the VSA manifest, none of it with user
    data. Per request, the server only fills the template's slots with escaped text and adds
    a minimal resume block; the runtime resumes the page that is already painted, by slot
    index. The principle "Zero Per-Session Visual Generation" becomes **"Zero Per-Session
    Rendering"**: the server never runs components, computes layout or generates images per
    user. Filled pages are private (`Cache-Control: no-store`, `Vary: Cookie`); templates,
    slot maps, manifests and the runtime stay public and cacheable. The benchmark machine is the
    official measurement machine from Sprint 5 on.
15. Runtime modules (decision `docs/decisions/2026-11-29-runtime-modules.md`). The universal
    runtime is a SET OF UNIVERSAL MODULES (core + resume + transport + DOM renderer; Canvas
    renderer; semantic bridge; dynamic projection…). Each module is one app-agnostic file with
    the same hash for every app that uses it. A page downloads only the modules of the
    capabilities its manifest declares; anything else is loaded on demand (for example the
    Canvas → DOM fallback). ASEF = 0 still holds: no executable byte is specific to an app.
    H-RUNTIME-SHARING is evaluated per module.

## Mistakes Luxel does not repeat (verifiable rules)

- No blank screen waiting for JavaScript: the first paint does not depend on the runtime.
- No hydration: the runtime never re-creates or re-renders what the server already sent.
- No components run per request: the server only fills slots.
- No app code in the browser (ASEF = 0).
- No business logic in the client.
- No computation in the browser (Sprint 7): totals, pages, searches, chart values, formats and
  versions are the server's; the shipped DOM modules contain no arithmetic operator
  (`tests/conformance/no-client-compute.test.mjs`). A need that does not fit goes to GAPS.md.
- No duplicated data: a text that goes in a slot is not repeated in the resume block.
- No waterfalls before painting: never document → JS → data → paint.
- No page re-render on update: only the affected slots change.
- No personalized pages in shared caches.

## Stack

- TypeScript estricto, npm workspaces, Node.js con http nativo.
- Runtime cliente: cero dependencias en ejecución.
- Tests: node:test o Vitest; Playwright para E2E (reutiliza examples/bench
  para la medición).
- PostgreSQL mediante docker compose.

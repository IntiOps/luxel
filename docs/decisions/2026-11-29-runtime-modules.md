# Decision 2026-11-29 — The universal runtime becomes a set of universal modules

- Recorded: 2026-11-29, Sprint 6 brief, Step 0 (verbatim text below).
- Affects: `CLAUDE.md` (decision 7, new decision 15), the runtime build (`packages/runtime/build.mjs`),
  the host (which modules a page loads), the decision 7 conformance test, and every Sprint 6 ADR.

Aprobado por el responsable del proyecto: el runtime universal pasa a
ser un CONJUNTO DE MÓDULOS UNIVERSALES. Cada módulo es un archivo
agnóstico de la aplicación, idéntico (mismo hash) para cualquier app que
lo use. Cada pantalla descarga solo los módulos de las capacidades que
declara. ASEF = 0 se mantiene: ningún byte ejecutable es específico de
una app. H-RUNTIME-SHARING se evalúa por módulo.

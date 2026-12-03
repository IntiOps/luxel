# Decision 2026-11-29 — Slot projection

- Recorded: 2026-11-29, Sprint 5 brief, Step 0 (verbatim text below).
- Affects: `CLAUDE.md` (decision 14, "Mistakes Aegis does not repeat"), ADR-008, and every Sprint 5 ADR.

Aprobado por el responsable del proyecto: el modelo de Aegis es la
proyección compilada por slots. El principio 'Zero Per-Session Visual
Generation' se reformula como 'Zero Per-Session Rendering': el servidor
nunca ejecuta componentes, calcula layout ni genera imágenes por
usuario; solo rellena slots compilados con texto escapado. Las páginas
con slots rellenos son privadas (Cache-Control: no-store; Vary: Cookie).
Plantillas, mapas de slots, manifiestos y runtime siguen siendo públicos
y cacheables, sin datos de usuario. La máquina de medición es la máquina oficial
de medición desde el Sprint 5.

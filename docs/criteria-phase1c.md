# Frozen criteria — Sprint 6 (Phase 1): paint without contention, modular runtime, compact wire, defineEvent and policies

- **Source:** the Sprint 6 brief, section "Criterios congelados del Sprint 6" (verbatim copy).
- **Freeze date:** 2026-11-29
- **Freeze commit:** `ca907502f0bfc58cc46ad569717e997294c1de14`

These criteria are not modified after the freeze commit. Objections go to the sprint report, under
"Criterios cuestionados". `docs/criteria.md` (Phase 0), `docs/criteria-phase1a.md` (Sprint 4) and
`docs/criteria-phase1b.md` (Sprint 5) are not touched.

## Criterios congelados del Sprint 6

| ID | Hipótesis | Medición | Se refuta si… |
|---|---|---|---|
| H-BOOT v3 | Sin competencia en el camino crítico, Aegis DOM pinta en frío al menos tan rápido como Astro | Cold FVP p50, 4G + CPU x4, escenario A, the benchmark machine | > 1,1 × Astro → REFUTED; entre 1,0 × y 1,1 × → PARTIALLY VERIFIED; ≤ 1,0 × → VERIFIED |
| H-INTERACTIVE v2 | Aegis DOM sigue siendo interactivo antes que Astro tras diferir el runtime | Cold interactive desde el TTFB, 4G + CPU x4 | Aegis ≥ Astro |
| H-RUNTIME-MODULES | Una vista DOM compilada descarga solo lo que usa, sin código de la app | Bytes ejecutables Brotli que descarga /dom/secure-transfer; hash de cada módulo en las dos apps | > 8 KiB, algún módulo distinto entre apps o algún byte específico de app |
| H-WIRE-A | Con el cable 0.6, Aegis gasta por actualización en caliente lo mismo o menos que las baselines JSON en el escenario A | Bytes por actualización (petición + respuesta, en wire) frente a 01, 02 y 04 | > HTMX → REFUTED; ≤ HTMX pero > JSON → PARTIALLY VERIFIED; ≤ JSON → VERIFIED |
| H-WIRE-D | En D-mini, Aegis gasta por actualización menos que HTMX | d̄ frente a f̄ en caliente | d̄ ≥ f̄ |
| H-DYN-MODULE | La proyección dinámica es opcional y funciona | Una vista compilada descarga 0 bytes del módulo; la superficie dinámica de ejemplo y el respaldo Canvas → DOM pasan su E2E | La vista compilada lo descarga o algún E2E falla |
| H-DEFINE-TYPES | Los errores en handlers se detectan al compilar | Corpus de al menos 8 handlers erróneos | Alguno compila sin error de TypeScript |
| H-EXPOSURE | El build y aegis check detectan las fugas declaradas | Corpus sembrado de al menos 20 fugas | Detección < 100 % |
| H-POLICY-GEN | Las superficies dinámicas que violan políticas se rechazan antes de proyectarse | Corpus sembrado (evento fuera de contrato, colección sin límite, HTML en datos, payload excesivo, componente no permitido) | Alguna se proyecta |
| SEC-WIRE | Cable, módulos y proyector no abren vulnerabilidades | Matriz completa, fuzzing del formato 0.6, inyección de marcadores, SRI y CSP de los módulos | Cualquiera falla |
| Informativas | Desglose del coste de servidor, H-DX-HANDLER (líneas del handler frente a la ruta de 01) y H-INFO-MIN | Según los pasos 6 y 8 | Sin veredicto |
| Regresión | Nada de lo verificado empeora | H-RESUME, H-NO-DUP, ASEF = 0, IDLE, hover, warm FVP de Aegis DOM no peor que en el Sprint 5 (+5 %), todas las suites | Cualquiera falla |

# Frozen criteria — Sprint 5 (Phase 1): compiled slot projection

- **Source:** the Sprint 5 brief (slot projection), section "Criterios congelados del Sprint 5"
  (verbatim copy).
- **Freeze date:** 2026-11-29
- **Freeze commit:** `d74dbc56defe90765ea7e1a8df33d21906a29479`

These criteria are not modified after the freeze commit. Objections go to the sprint report, under
"Criterios cuestionados". `docs/criteria.md` (Phase 0) and `docs/criteria-phase1a.md` (Sprint 4)
are not touched.

**Superseded freeze, recorded for audit.** Commits `aa7454b` and `c50370a` froze in this file the
table of an earlier Sprint 5 brief ("compilador desde JSX/TSX"). The project owner withdrew that
brief and replaced it with this one before any code or measurement existed. This file now holds
the replacement table. No verdict was ever issued against the withdrawn table.

## Criterios congelados del Sprint 5

| ID | Hipótesis | Medición | Se refuta si… |
|---|---|---|---|
| H-BOOT v2 | Con proyección por slots, Aegis DOM pinta en frío al menos tan rápido como Astro | Cold FVP p50, 4G + CPU x4, escenario A, runtime universal, the benchmark machine | > 1,2 × Astro → REFUTED; entre 1,0 × y 1,2 × → PARTIALLY VERIFIED; ≤ 1,0 × → VERIFIED |
| H-INTERACTIVE | Aegis DOM es interactivo antes que Astro | Cold interactive desde el TTFB, 4G + CPU x4 | Aegis ≥ Astro |
| H-RESUME | El runtime reanuda sin hidratar | MutationObserver desde la llegada del HTML hasta el montaje: 0 nodos creados para partes estáticas y 0 re-renderizados; CLS 0 durante el montaje | Cualquier nodo estático creado o re-renderizado, o CLS > 0 |
| H-SLOT-COST | Rellenar slots cuesta mucho menos que un SSR | Tiempo de servidor por página vista, p50, 1.000 peticiones, frente a la página SSR de Astro | Aegis > 0,25 × Astro |
| H-NO-DUP | El bloque de reanudación no duplica datos | Ningún texto de un slot aparece también en el bloque de reanudación (test) | Algún texto duplicado |
| SEC-SLOTS | El modelo no abre vulnerabilidades | Fuzzing de slots, no-store, plantillas sin datos, CSP y matriz completa | Cualquiera falla |
| H-COMPILE-EQ | Lo generado desde TSX es equivalente a lo escrito a mano | Comparación semántica en login, secure-transfer y device-panel (referencias de plantilla e índices de slot documentados como añadidos); E2E sin cambios | Diferencia semántica no documentada o E2E fallido |
| H-COMPILE-DET | El build es determinista | Dos builds limpios desde directorios distintos: mismos bytes y hashes, plantillas incluidas | Cualquier byte distinto |
| H-COMPILE-ERR | Los errores típicos de un dev de React tienen diagnóstico útil en texto y en JSON | Corpus de al menos 15 vistas erróneas | Alguna compila sin error, o falta archivo:línea:columna, código o sugerencia |
| H-DX-LOC (informativa) | Una vista Aegis tiene líneas comparables a la página React | Líneas de la vista sin estilos frente a 01-react-spa | Sin veredicto |
| Regresión | Nada de lo verificado se rompe | ASEF = 0, runtime compartido, matriz 63/63, IDLE, hover, sin JS de cliente, runtime ≤ +1 KiB Brotli | Cualquiera falla |

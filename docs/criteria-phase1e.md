# Frozen criteria — Sprint 8 (Phase 1): early send, scenarios B and C, multi-instance and Gate 2

- **Source:** the Sprint 8 brief, section "Criterios congelados del Sprint 8" (verbatim copy).
- **Freeze date:** 2026-11-30
- **Freeze commit:** `c857cfeb0b560f2af0179b57750a9b8158f03670`

These criteria are not modified after the freeze commit. Objections go to the sprint report, under
"Criterios cuestionados". `docs/criteria.md` (Phase 0), `docs/criteria-phase1a.md` (Sprint 4),
`docs/criteria-phase1b.md` (Sprint 5), `docs/criteria-phase1c.md` (Sprint 6) and
`docs/criteria-phase1d.md` (Sprint 7) are not touched.

## Criterios congelados del Sprint 8

| ID | Hipótesis | Medición | Se refuta si… |
|---|---|---|---|
| H-STREAM | Con datos lentos, enviar antes la plantilla compilada pinta antes que la mejor baseline | Cold FVP p50 4G + CPU x4, escenario A, latencia de datos 30 y 100 ms, frente a la mejor variante de control (con su streaming o flush) | > 1,0 × la mejor en 100 ms → REFUTED; ≤ 1,0 × en 100 ms pero > 1,0 × en 30 ms → PARTIALLY VERIFIED; ≤ 1,0 × en ambas → VERIFIED |
| H-STREAM-SAFE | El envío anticipado no rompe seguridad ni estabilidad visual | Cabeceras y CSP idénticas con y sin envío anticipado; error tras el primer byte → estado de error compilado sin detalles; sin sesión válida no se envía ningún byte de la plantilla de la vista; CLS ≤ 0,02 | Cualquiera falla |
| H-CSS-CRITICAL | Una vista con más de 4 096 B de CSS pinta como una que cabe | Cold FVP p50 4G + CPU x4 de guía y agencias frente a cobranza (latencia 0); CLS | Guía o agencias > 1,1 × cobranza, o CLS > 0,02 |
| H-DASH | El dashboard se actualiza con menos bytes que la mejor baseline y sin cálculo en el cliente | Bytes por refresco con y sin cambio; con respuestas bloqueadas ningún valor cambia | Bytes por refresco con cambio > 1,0 × la mejor baseline, o algún valor cambia sin servidor |
| H-TRANSACTIONS | Paginar, buscar y ordenar 10 000 filas cuesta como mucho lo que la mejor baseline | Bytes y round trip por cambio de página, búsqueda y orden; cold FVP de /transactions (latencia 30 ms); E2E de equivalencia en todas | Bytes por operación > 1,0 × la mejor, o cold FVP > 1,1 × la mejor variante de control |
| H-INTERACTIVE-B-C | La ventaja de interactividad sin hidratación se mantiene en B y C | Cold interactive desde TTFB, 4G + CPU x4, frente a la variante de control de Astro | > 0,8 × el control de Astro en B o en C |
| H-MULTI | Aegis funciona en varios nodos sin afinidad | E2E repartido entre 3 nodos; 20 envíos en 3 nodos → 1 efecto; nodo caído a mitad → sin duplicado; rotación y revocación en todos los nodos | Cualquiera falla |
| SEC-CACHE | Una caché compartida nunca sirve datos de un usuario a otro | Prueba de dos usuarios con caché correcta; cabeceras de páginas rellenas y eventos | Algún dato de A llega a B, o una respuesta con datos es almacenable |
| H-MODULE-BUDGETS v2 | Lo nuevo cabe en módulos sin crecer el core | Core ≤ 8 144 B; cada módulo nuevo o ampliado ≤ 2 KiB; el escenario A sigue descargando solo el core | Algún presupuesto se supera o el core crece |
| Informativas | Causa de los 38 ms; bytes por operación detrás de HTTP/2; coste con concurrencia 50; caché mal configurada; todo con latencia 0 | Pasos 1, 7, 8, 9 | Sin veredicto (si la causa de los 38 ms es el orden del documento, se corrige y se vuelve a medir) |
| Regresión | Nada de lo verificado empeora | H-BOOT v3, H-INTERACTIVE v2, H-WIRE-A, H-WIRE-D, H-SNAPSHOT, H-NO-CLIENT-COMPUTE, H-FORMS, SEC-S7, H-AUTHZ-MATRIX, H-I18N-BASE, H-RESUME, H-NO-DUP, ASEF = 0, IDLE, hover, todas las suites | Cualquiera falla |

# Frozen criteria — Sprint 7 (Phase 1): business capabilities, first-paint fairness control and security

- **Source:** the Sprint 7 brief, section "Criterios congelados del Sprint 7" (verbatim copy).
- **Freeze date:** 2026-11-30
- **Freeze commit:** `bb9ddb06a7529ce824952abd73ce56a150f096ff`

These criteria are not modified after the freeze commit. Objections go to the sprint report, under
"Criterios cuestionados". `docs/criteria.md` (Phase 0), `docs/criteria-phase1a.md` (Sprint 4),
`docs/criteria-phase1b.md` (Sprint 5) and `docs/criteria-phase1c.md` (Sprint 6) are not touched.

## Criterios congelados del Sprint 7

| ID | Hipótesis | Medición | Se refuta si… |
|---|---|---|---|
| H-BOOT-ARCH | Con el mismo tratamiento de CSS para todos, Aegis DOM sigue pintando en frío al menos tan rápido como la mejor baseline | Cold FVP p50, 4G + CPU x4, escenario A: Aegis DOM frente a las variantes de control de Astro, HTMX y Vanilla | > 1,1 × la mejor → REFUTED (la ventaja era del CSS); entre 1,0 × y 1,1 × → PARTIALLY VERIFIED; ≤ 1,0 × → VERIFIED |
| H-SNAPSHOT | Las vistas se leen en una instantánea consistente y sin viajes extra | Test de concurrencia (10 000 lecturas con un escritor activo) y número de viajes a la base de datos por lectura | Alguna página mezcla versiones, o Aegis hace más viajes que Astro |
| H-NO-CLIENT-COMPUTE | Ningún valor mostrado se calcula en el navegador | Con las respuestas del servidor bloqueadas, cambiar entradas no altera ningún total, ningún gráfico ni ninguna paginación; análisis estático: ningún módulo del runtime hace aritmética sobre datos | Algún valor cambia sin respuesta del servidor, o hay aritmética sobre datos en el runtime |
| H-FORMS | Las vistas guía, agencias y gráfico funcionan con todo el cálculo en el servidor | E2E: filas de 1 a 50, select con búsqueda en el servidor, fecha, total del servidor, envío idempotente; tabla paginada con búsqueda y 3 acciones por fila; barras con número variable | Algún E2E falla |
| H-MODULE-BUDGETS | Las capacidades nuevas caben en módulos opcionales sin crecer el core | Brotli por módulo: core ≤ 8 192 B (sin crecer respecto al Sprint 6); cada módulo nuevo o ampliado ≤ 2 KiB (estimación previa: formularios ~1,5 KiB, colecciones ~0,6 KiB, numérico ~0,3 KiB); el escenario A sigue descargando solo el core | Algún módulo supera su presupuesto, el core crece, o el escenario A descarga más |
| SEC-S7 | Las capacidades nuevas no abren vulnerabilidades | Corpus de al menos 10 slots prohibidos rechazados; casos de ligadura de contexto en la matriz; evento sin política → error; ids de otro ámbito rechazados; límites; 20 envíos paralelos → 1 efecto; Fetch Metadata; objetos sin prototipo; diagnósticos escapados; mXSS en 3 motores; matriz completa | Cualquiera falla |
| H-AUTHZ-MATRIX | Ninguna combinación no autorizada produce efecto | Matriz rol × evento × recurso generada desde el contrato, enviada sin runtime | Alguna combinación no permitida produce efecto o filtra datos |
| H-I18N-BASE | Las bases del multiidioma funcionan sin tocar el runtime | Una vista construida en es y en desde catálogos; falta de traducción → error del compilador; el servidor devuelve claves y argumentos, nunca frases; atributo lang; mismo hash del runtime en los dos idiomas | Cualquiera falla |
| Informativas | Coste del viaje para recalcular una fila o paginar; bytes por operación de las vistas nuevas; coste de servidor con desglose | Paso 7 | Sin veredicto |
| Regresión | Nada de lo verificado empeora | H-BOOT v3 (≤ 1,0 × Astro), H-INTERACTIVE v2, H-WIRE-A, H-WIRE-D, H-RESUME, H-NO-DUP, ASEF = 0, IDLE, hover, todas las suites | Cualquiera falla |

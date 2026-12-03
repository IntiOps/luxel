# Criterios congelados — Sprint 4 (Fase 1)

- **Fuente:** prompt del Sprint 4, sección "Criterios congelados del Sprint 4" (copia literal).
- **Fecha de congelación:** 2026-11-29
- **Commit de congelación:** `a74d040f3161fc82c742cfb12af9bd78b1f381bc`

Estos criterios no se modifican después de este commit. Las objeciones van al informe del sprint,
en "Criterios cuestionados". `docs/criteria.md` (Fase 0) no se toca.

## Criterios congelados del Sprint 4

| ID | Hipótesis | Medición | Se refuta si… |
|---|---|---|---|
| H-DELTA-REL v2 | Con la misma política de cabeceras de API en todas las implementaciones, la respuesta de Aegis a una transferencia válida es menor que la de HTMX | Bytes transferidos en wire (cabeceras + cuerpo), HAR, misma regla de compresión para todos | Aegis no es al menos un 10 % menor que HTMX |
| H-AMORTIZATION v2 | El coste por actualización en caliente de Aegis (d̄) es menor que el de HTMX (f̄), y por tanto la curva de Aegis queda por debajo de la de HTMX a partir de algún n ≤ 20 y no vuelve a cruzarla | Curvas B(n), n = 0 a 20, en caliente, escenarios A y D-mini, Aegis DOM y Visual frente a 05-htmx | d̄ ≥ f̄ en A y en D-mini → REFUTED. Solo en uno de los dos → PARTIALLY VERIFIED |
| H-BOOT | La carga en frío de Aegis DOM es competitiva con Astro | Cold FVP p50, serie 4G con CPU x4, escenario A | Aegis DOM supera 1,2 × el cold FVP de 02-react-astro |
| H-PROTO 0.4 | Colecciones y parámetros caben en el contrato común sin ramas por renderer | D-mini con 1 colección y ≤ 3 eventos; mismo manifiesto para DOM, Visual y Pure; test de "sin ramas por renderer" en el gateway | Necesita más de 1 colección o más de 3 eventos, o aparece alguna rama por renderer |
| H-SEC-EQ (regresión) | La matriz sigue pasando con el protocolo 0.4 y la gramática nueva | Matriz completa + fuzzing de colecciones y parámetros, con cargos contados en PostgreSQL | Cualquier ataque tiene éxito en cualquier implementación |
| F6 (regresión) | Ninguna confirmación anterior visible durante un evento en curso | Test E2E de texto y píxeles | Se ve la confirmación anterior |
| F1 (regresión) | Sin texto superpuesto en forced-colors (emulado) | Test automático | Hay superposición. (El perfil Accessible sigue en pausa hasta la sesión con lector de pantalla) |
| Pure-teclado | D-mini operable completamente con teclado en Pure | Test E2E | Alguna acción no es alcanzable o activable con teclado |

Informativas (sin veredicto): H-RUNTIME-SHARING y ASEF se vuelven a
comprobar y deben seguir siendo VERIFIED y 0; tamaño Brotli por módulo del
runtime frente al presupuesto.

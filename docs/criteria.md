# Criterios congelados — Fase 0

- **Fuente:** `docs/proposal-v0.2.1.md`, sección "Hipótesis falsables".
- **Fecha de congelación:** 2026-11-29
- **Commit de congelación:** `7986fdf81f9416bfec4b8c58f7b8bda235f92c33`

Estos criterios no se modifican después de medir. Si durante la Fase 0 un
criterio parece injusto o ambiguo, se anota en la sección "Criterios
cuestionados" al final, sin cambiar el veredicto.

Veredictos posibles: VERIFIED, PARTIALLY VERIFIED, NOT VERIFIED, REFUTED,
NOT MEASURED.

## Condiciones de medición (comunes a todas las hipótesis)

- **Serie principal:** servidores en local, sin red, misma máquina, al menos 5
  ejecuciones por caso. Se reportan mediana y p95.
- **Serie secundaria:** throttle 4G con CPU ralentizada x4. Es informativa; los
  veredictos se basan en la serie principal salvo que se indique lo contrario.
- **Se registran:** versión de Chromium, Node.js, sistema operativo, CPU, RAM y
  commit del repositorio.
- **Implementaciones comparadas:**
  - 01-react-spa, 02-react-astro, 04-vanilla y 05-htmx;
  - 03-aegis en tres variantes: DOM, Visual Accessible y Visual Pure.
- **Escenario A:** la página `/secure-transfer` en todas las implementaciones.
- **"En frío":** caché del navegador vacía y conexión nueva.
- **"En caliente":** runtime, manifiesto, atlas y demás recursos públicos ya
  cacheados (segunda carga en el mismo perfil del navegador).
- Las mediciones de v1 y v2 anteriores al Sprint 1 no se usan para veredictos:
  01 y 02 ahora usan PostgreSQL, así que todo se mide de nuevo en la misma
  sesión.

## Hipótesis de la Fase 0

| ID | Hipótesis | Medición | Se refuta si… | Activo |
| --- | --- | --- | --- | --- |
| H-PROTO | El contrato funcional (eventos, entradas, estados, slots) es idéntico para todos los renderers; las diferencias viven solo en capacidades opcionales | El mismo manifiesto de `/secure-transfer` alimenta Aegis DOM y Aegis Visual; los mismos fixtures pasan con ambos; revisión del código del gateway | Un renderer exige otro contrato de eventos u otro modelo de estado, o el gateway tiene alguna rama por renderer | VSA |
| H-RUNTIME-SHARING | Dos apps funcionalmente distintas (secure-transfer y device-panel) usan un runtime con hash idéntico y 0 bytes de JS específico de app | SHA-256 del runtime servido en cada app; bytes de JS ejecutable por app; recompilación del runtime con otra app presente | Hash distinto, o algún byte ejecutable específico de app | Runtime universal |
| H-AMORTIZATION | Existe un punto de equilibrio en bytes por sesión frente a 05-htmx | Curva de bytes transferidos por sesión según el número de actualizaciones (0 a 20), en frío y en caliente, para Aegis DOM y Aegis Visual, en los escenarios A y D-mini | En la Fase 0: no hay equilibrio con 20 actualizaciones o menos, en caliente, ni en A ni en D-mini → NOT VERIFIED para F0. El veredicto global queda pendiente de B y C (Fase 1) | VSA, atlas |
| H-DELTA-ABS | Un cambio de saldo cabe en menos de 50 B de payload de aplicación | Bytes del array de delta serializado (sin envelope) | ≥ 50 B (solo informativa) | VSA |
| H-DELTA-REL | La respuesta completa de Aegis a una transferencia válida es menor que la respuesta HTMX equivalente | Bytes en wire de la respuesta (cabeceras + cuerpo), medidos con HAR, comprimidos y sin comprimir; el veredicto se da sobre el tamaño transferido | Aegis ≥ HTMX, o la diferencia es < 10 % | VSA |
| H-CANVAS-A11Y | Aegis Visual es usable en el perfil que declara | **Accessible:** tarea completa (rellenar y enviar, leer error y confirmación) con teclado, con NVDA o VoiceOver, zoom al 200 % sin pérdida de contenido, forced-colors y autocompletado. **Pure:** operación completa con teclado y táctil, foco visible y mensajes de error visibles; no exige lector de pantalla | Accessible: falla cualquiera de sus puntos → Visual no apto para servicios al consumidor en esa variante (no afecta a VSA ni a Aegis DOM). Pure: falla cualquiera de sus puntos | Renderer Canvas |
| H-TAMPER (L1) | Aegis Visual eleva el coste de la manipulación genérica | Script L1, que solo usa consultas DOM genéricas (selectores, búsqueda de texto) sin conocer Aegis, intenta leer el saldo y añadir un campo que el usuario pueda enviar, contra todas las implementaciones | No hay ventaja en L1: el script tiene éxito contra Aegis Visual igual que contra las baselines DOM. Entonces se retira la afirmación | Renderer Canvas |
| H-TAMPER (L2) | Informativa: se espera que la ventaja desaparezca | Script L2, un adaptador que conoce Aegis (hooks de fetch o de los mensajes VSA) | No se refuta: se documenta en qué nivel desaparece la ventaja | — |
| H-SEC-EQ | Con el runtime omitido, el gateway y los backends de las baselines rechazan toda la matriz de ataques | Matriz de seguridad con peticiones directas, sin cliente: rechazo, ninguna fuga de datos y ningún cargo (contado en PostgreSQL) | Un ataque de la matriz tiene éxito contra cualquier implementación | Visual Gateway |
| H-MULTICONTEXT (smoke) | Dos contextos en una página no se contaminan | Transferencia y device-panel montadas en la misma página: los eventos de uno no cambian el otro y cada petición lleva solo su token | Sin veredicto en la Fase 0; se informa del resultado | Runtime |

## Pruebas de conformidad (no son hipótesis)

- **IDLE:** 0 llamadas a `requestAnimationFrame` y CPU casi nula durante 10 s sin cambios.
- **Hover:** 0 peticiones de red por hover en 03-aegis.
- **Sin JS de cliente en `examples/03-aegis`.**
- **Presupuesto del runtime (objetivo experimental, no bloquea gates):** en Brotli, core ≤ 3 KiB, transporte ≤ 0,5 KiB, renderer DOM ≤ 1,5 KiB, renderer Canvas ≤ 3 KiB y puente semántico ≤ 1,5 KiB.

## Hipótesis de fases posteriores

Se congelarán al empezar su fase. Su definición está en la propuesta:
H-EXPOSURE, H-VISUAL-CONSISTENCY, H-HTML-IN-CANVAS, H-SCALE (F1);
H-MULTICLIENT, H-COMPOSITION, H-CAPABILITY-PROFILES, H-FEDERATION (F2);
H-COMPILE, H-GOVERNANCE (ASEF), H-COST (F3).

## Criterios cuestionados

(Vacío. Se anotan aquí las objeciones a un criterio sin cambiar su
veredicto.)

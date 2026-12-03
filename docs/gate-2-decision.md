### Gate 1 — Decisión: GO con cambios (2026-11-29)

# Gate 2 — Decisión

- **Fecha:** 2026-11-30
- **Decide:** responsable del proyecto
- **Evidencia:** docs/gate-2-evidence.md, docs/claims.md, docs/sprints/sprint-8-report.md (bb118b4)

## 1. Identidad

Aegis es un framework de proyección de información compilada (ni SPA ni SSR con
hidratación). Las vistas se escriben en TSX y se compilan una vez. El servidor
rellena huecos con datos y es la única autoridad. El navegador no calcula ni
decide nada, y no recibe código de la app.

Aegis es mejor en:

1. **Interactividad sin hidratación:** 0,42–0,46 × el tiempo de Astro en todos
   los escenarios, incluso con el mismo CSS.
2. **Rendimiento y seguridad del mejor caso por defecto.** Lo que otras
   alternativas solo igualan con configuración experta (CSS recortado e
   incrustado con hash, CSP con Trusted Types, COOP, flush), Aegis lo trae de
   serie. Con la configuración de serie de cada uno: primer pintado 0,56 ×
   Astro.
3. **Actualizaciones:** solo viajan los valores que cambian (dashboard 0,88 × la
   mejor alternativa; A ≤ JSON; D < HTMX).
4. **Seguridad comprobada:** matriz de ataques, matriz de autorización, mXSS en
   3 motores, varios nodos y caché compartida, sin código de la app en el
   navegador (ASEF = 0).
5. **Coste de servidor:** aproximadamente 0,6 × el tiempo y 0,4 × la CPU de Astro
   por página.

Aegis no afirma pintar antes que una alternativa configurada a mano igual que
él: empata (H-BOOT-ARCH y H-STREAM).

## 2. Decisión por activo

| Activo            | Decisión                      | Condiciones                                                                                                                                                              |
| ----------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Aegis DOM         | **GO con condiciones**   | Solo lo que lista docs/claims.md. El envío anticipado pasa a ser**opcional por vista y desactivado por defecto**. Se mantiene la regla "el navegador no calcula". |
| Runtime modular   | **GO**                   | Core congelado en 8 144 B (ADR-037); todo lo nuevo, en módulos.                                                                                                         |
| Protocolo VSA     | **GO con condiciones**   | Tombstones (eliminaciones y correcciones) antes de las pantallas de la aplicación piloto que anulan. Contexto estable de la página en cabeceras (ver §3). Sin push en la v0.1.        |
| Compilador        | **GO con condiciones**   | Subir y revisar el límite de anidamiento (12), que alcanzan layouts normales.                                                                                           |
| aegis check       | **GO con condiciones**   | Se amplía con los casos reales de la aplicación piloto.                                                                                                                                |
| Aegis Visual Pure | **NO-GO** para la Fase 2 | Código congelado como investigación; Visual Accessible pausado.                                                                                                        |

## 3. Hipótesis nuevas para recuperar ventaja (con criterio congelado antes de medir)

| ID            | Hipótesis                                                                                                                                                                                                              | Sprint                                         |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| H-DEFAULTS    | Con la configuración de serie de cada framework, Aegis es igual o mejor en primer pintado, interactividad y cabeceras de seguridad, y las alternativas necesitan N cambios de configuración para empatar (se cuentan) | 9                                              |
| H-READ-H2     | Con el contexto estable de la página en cabeceras (comprimibles por HPACK), una búsqueda u ordenación detrás de HTTP/2 cuesta ≤ 1,0 × la mejor alternativa, sin perder ninguna garantía de seguridad             | 9 (diseño revisado en el sprint de seguridad) |
| H-PILOT       | El la aplicación piloto en Aegis frente al la aplicación piloto en Next.js 16 actual: interactividad, bytes por página y por operación, coste de servidor y líneas de código por pantalla migrada                                                 | 9–10                                          |
| H-DX-EXTERNAL | Un desarrollador de React externo construye una vista con la documentación, sin ayuda, en un tiempo acotado                                                                                                            | 10                                             |

## 4. Hipótesis y líneas fuera de la v0.1

- **Se descartan:** H-VISUAL-CONSISTENCY, H-HTML-IN-CANVAS.
- **Solo si el piloto las necesita:** H-MULTICONTEXT completo, H-SCALE.
- **Después de la v0.1:** H-MULTICLIENT, H-COMPOSITION, H-CAPABILITY-PROFILES,
  H-FEDERATION, H-GOVERNANCE, H-COST, A2UI, push (SSE), adaptadores de Vue y
  Angular, multiidioma completo, perfiles de red adicionales, Speculation Rules.
- **Aparcado con condición de reapertura:** grafo de compilación semántica
  (build > 30 s o recarga en desarrollo > 500 ms en la aplicación piloto) y grafo de proyección
  visual (traza real con > 50 ms de layout en el navegador).

## 5. Fase 2: camino a Aegis v0.1

| Sprint | Objetivo                                                                                                                                                                                                                                                                                                                |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 9      | Producción con la aplicación piloto: contrato SessionStore (memoria, compartido, delegado al backend), logout, claves estables, recuperación tras reinicio, rate limiting compartido, tombstones, límite de anidamiento, envío anticipado opcional, contexto en cabeceras; H-DEFAULTS, H-READ-H2 y la primera medición de H-PILOT |
| 10     | Experiencia de desarrollo: create-aegis, servidor de desarrollo, documentación, app de ejemplo; H-DX-EXTERNAL; H-PILOT completo                                                                                                                                                                                        |
| 11     | Garantía de seguridad: cadena de procedencia (lo construido es lo entregado), representación intermedia con hashes, fuzzing diferencial, especificación de VSA para revisión externa, ADR del CSRF en el HTML, revisión del contexto en cabeceras                                                                  |
| 12     | Publicación v0.1: npm, versionado, licencia, changelog, claims públicos, revisión de seguridad externa                                                                                                                                                                                                               |

**Después de la v0.1:** un segundo piloto (convivencia con Vue;
inventario de pantallas; el mapa y el editor de notificaciones se quedan en Vue).

## 6. Reglas que se mantienen

- Criterios congelados antes de medir; el veredicto nunca se ajusta después.
- Toda comparación, con la misma configuración (CSS, cabeceras de seguridad,
  flush) y en la misma máquina. La configuración por defecto se reporta aparte.
- Los agentes no modifican aserciones de tests/security ni docs/criteria*;
  cualquier adaptación va en un commit aparte con revisión humana.
- Nunca afirmar que Canvas, WASM u ofuscación protegen datos.
- Mediciones con veredicto solo en la máquina de medición, aislado; nada más corre ahí
  durante una serie.

## 7. Piloto de la aplicación piloto (en paralelo, en su repositorio)

- Convive con Next.js; no lo sustituye en producción hasta tener paridad y
  aprobación.
- La migración de base de datos (columnas de versión, triggers) en datos reales
  solo con copia de seguridad, downgrade de Alembic probado y prueba en staging.
- La autoridad, en FastAPI; ningún cálculo ni autorización en el navegador.
- vendor/aegis actualizado a bb118b4 (incluye S8-1 y S8-2).
- Los artefactos del build (SlotMap, manifiestos) no se editan a mano ni se
  versionan.

## 8. Acciones del responsable

- Restaurar en la máquina de medición workload C y la prioridad de workload A y workload B.
- Confirmar que el remoto es privado antes de cualquier push.
- Revisar el commit d176ab8 (Sprint 7) y la adaptación de SEC-SLOTS (Sprint 8).
- Actualizar docs/claims.md: la afirmación 17 pasa a "opcional"; añadir la
  afirmación "mejor caso por defecto" cuando H-DEFAULTS se verifique.

# Gate 2 — Decisión

- **Fecha:** 2026-11-30
- **Decide:** responsable del proyecto
- **Evidencia:** docs/gate-2-evidence.md, docs/claims.md, docs/sprints/sprint-8-report.md (commit bb118b4)

## Resumen

La Fase 1 se cierra. Aegis no pinta antes que la mejor alternativa con la misma
configuración (H-BOOT-ARCH y H-STREAM refutados): empata. Su ventaja demostrada
es otra:

- interactividad sin hidratación (0,42–0,46 × Astro);
- menos bytes al actualizar una página;
- ningún cálculo ni código de la app en el navegador;
- seguridad comprobada por construcción, también con varios nodos y caché
  compartida.

**Posicionamiento:** aplicaciones de negocio escritas en React (TSX),
interactivas al instante, con el servidor como única autoridad y la seguridad
comprobada por el compilador. Aegis no se presenta como "el que pinta primero".

## Decisión por activo

| Activo                               | Decisión                               | Condiciones                                                                                                                                                                                                                                            |
| ------------------------------------ | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Aegis DOM                            | **GO con condiciones**            | Solo se afirma lo que lista docs/claims.md. El envío anticipado pasa a ser**opcional por vista y desactivado por defecto** (empata en rendimiento y un fallo tras el primer byte responde 200). Se mantiene la regla "el navegador no calcula". |
| Runtime modular                      | **GO**                            | Core congelado en 8 144 B (ADR-037). Todo lo nuevo, en módulos.                                                                                                                                                                                       |
| Protocolo VSA                        | **GO con condiciones**            | Eliminaciones y correcciones en vistas versionadas (tombstones) antes de las pantallas de la aplicación piloto que anulan o corrigen (liquidaciones, guías). Sin push en la v0.1.                                                                                    |
| Lecturas (búsqueda, orden, página) | **Se acepta el coste en la v0.1** | Siguen como eventos con contexto de seguridad (+7 % de bytes). Una ruta GET para lecturas sin efectos se estudia en el sprint de seguridad, solo con revisión de seguridad y nunca solo por bytes.                                                    |
| Compilador                           | **GO con condiciones**            | Revisar el límite de anidamiento (12) antes del piloto: lo alcanzan layouts normales.                                                                                                                                                                 |
| aegis check                          | **GO con condiciones**            | Solo detecta los tipos sembrados; se amplía con los casos que salgan de la aplicación piloto.                                                                                                                                                                        |
| Aegis Visual Pure (Canvas)           | **NO-GO** para la Fase 2          | El código se conserva, congelado, como investigación. Visual Accessible sigue pausado.                                                                                                                                                               |

## Hipótesis sin congelar y fases previstas

- **Se descartan:** H-VISUAL-CONSISTENCY y H-HTML-IN-CANVAS.
- **Solo si el piloto de la aplicación piloto las necesita:** H-MULTICONTEXT completo y H-SCALE.
- **Se aplazan hasta después de la v0.1:** H-MULTICLIENT, H-COMPOSITION,
  H-CAPABILITY-PROFILES, H-FEDERATION, H-GOVERNANCE, H-COST, A2UI, push (SSE),
  adaptadores de Vue y Angular, multiidioma completo y nuevos perfiles de red.

## Fase 2 redefinida: camino a Aegis v0.1

| Sprint | Objetivo                                                                                                                                                                                                                                                                                        |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 9      | Preparación para producción con la aplicación piloto: contrato SessionStore (memoria, compartido, delegado al backend), logout, claves estables, recuperación tras reinicio, rate limiting compartido entre nodos, tombstones, límite de anidamiento, envío anticipado opcional, huecos reales del piloto |
| 10     | Experiencia de desarrollo: create-aegis, servidor de desarrollo, documentación, app de ejemplo, prueba con un desarrollador de React externo                                                                                                                                                   |
| 11     | Garantía de seguridad: cadena de procedencia, representación intermedia con hashes, fuzzing diferencial, especificación de VSA, ADR del CSRF en el HTML, ruta de lectura GET (decisión)                                                                                                     |
| 12     | Publicación v0.1: npm, versionado, licencia, changelog, claims públicos, revisión de seguridad externa                                                                                                                                                                                       |

El piloto de la aplicación piloto sigue en paralelo, en su repositorio. No se despliega
sustituyendo a Next.js hasta tener paridad.

## Acciones del responsable

- Restaurar en la máquina de medición los contenedores de workload C y la prioridad de
  workload A y workload B (§8 del informe del Sprint 8).
- Confirmar que el remoto es privado antes de cualquier push.
- Actualizar docs/claims.md: la afirmación 17 pasa a "envío anticipado opcional".

| Activo                  | Decisión                                                                                                                   |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Protocolo VSA           | Sigue. Revisión 0.4: sobre de mensajes más ligero, colecciones y eventos con parámetros, transiciones locales declaradas |
| Runtime universal       | Sigue                                                                                                                       |
| Aegis DOM               | Sigue hasta los escenarios B y C                                                                                            |
| Aegis Visual Pure       | Sigue; requiere navegación por teclado                                                                                     |
| Aegis Visual Accessible | En pausa hasta corregir F1 y superar una sesión con lector de pantalla con personas                                        |
| Plantillas y atlas      | Siguen (el exceso por actualización no estaba ahí)                                                                        |
| Visual Gateway          | Sigue                                                                                                                       |
| Compilador              | Sigue, después de estabilizar el protocolo                                                                                 |

Nuevo orden de la Fase 1:

- Sprint 4: revisión del protocolo y correcciones.
- Sprint 5: compilador.
- Sprint 6: H-EXPOSURE y H-VISUAL-CONSISTENCY.
- Sprint 7: escenarios B y C.
- Sprint 8: multi-instancia, H-MULTICONTEXT y HTML-in-Canvas → Gate 2.

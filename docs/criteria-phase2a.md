# Frozen criteria — Sprint 9 (Phase 2): production with the pilot application and the default advantage

- **Source:** the Sprint 9 brief, section "Criterios congelados del Sprint 9" (verbatim copy).
- **Freeze date:** 2026-11-30
- **Freeze commit:** `2d79120e1e3fc4900c739b200e053233e02cd919`

These criteria are not modified after the freeze commit. Objections go to the sprint report, under
"Criterios cuestionados". `docs/criteria.md` (Phase 0) and `docs/criteria-phase1a.md` to
`docs/criteria-phase1e.md` (Sprints 4–8) are not touched.

## Criterios congelados del Sprint 9

| ID | Hipótesis | Medición | Se refuta si… |
|---|---|---|---|
| H-SESSION-CONTRACT | Los tres adaptadores de sesión cumplen el mismo contrato | Test de conformidad (memoria, PostgreSQL, delegado): rotación en login, logout en todos los nodos, revocación, caducidad, purga; ids guardados con hash | Algún caso falla en algún adaptador |
| H-RESTART | Un reinicio o un despliegue no cierra sesiones ni invalida páginas abiertas | Con store compartido y claves estables: reiniciar los nodos uno a uno durante un E2E; rotar la clave | Alguna sesión válida se pierde o algún evento válido falla |
| H-PROD-CONFIG | Producción no arranca insegura | Sin AEGIS_VIEW_KEYS, con varios nodos y store en memoria, o con configuración inválida → no arranca, con error claro y sin secretos; logs sin tokens ni cookies; rate limit global en 3 nodos | Arranca en alguno de esos casos, un log contiene un secreto, o el límite se multiplica por nodo |
| H-READ-H2 | Con el contexto en cabeceras, las lecturas detrás de HTTP/2 no cuestan más que la mejor alternativa | Bytes en el cable (TLS, HTTP/2, HPACK) de búsqueda, ordenación y página en /transactions, desde la segunda petición de la página | Búsqueda u ordenación > 1,0 × la mejor alternativa detrás de HTTP/2, o se pierde alguna garantía de SEC-S7, SEC-WIRE o SEC-CACHE |
| H-TOMBSTONE | Eliminaciones y correcciones llegan exactas a clientes con versiones anteriores | E2E: anular y corregir con páginas abiertas en versiones antiguas; dashboard con correcciones; 10 000 lecturas con un escritor que anula y corrige | Algún cliente muestra un registro eliminado, un valor antiguo o un estado mezclado |
| H-DEFAULTS | Con la configuración de serie de cada uno, Aegis es igual o mejor, y las alternativas necesitan configuración para empatar | Cold FVP e interactividad (4G + CPU x4, escenario A) de serie; lista común de cabeceras de seguridad; número de cambios de configuración de los Sprints 7–8 | Alguna alternativa de serie supera a Aegis de serie en FVP o interactividad, o tiene una cabecera de la lista que Aegis no tiene |
| H-PILOT | El the pilot application en Aegis supera al the pilot application en Next.js actual en las pantallas comunes | Por pantalla: cold interactive, cold FVP, JS descargado, CPU de servidor del frontend por página | Interactividad > 0,8 × Next.js, FVP > 1,0 ×, JS > 0,25 × o CPU > 1,0 × en alguna pantalla |
| H-NESTING | Los layouts reales compilan | Las vistas de the pilot application y del laboratorio compilan sin superar el límite; coste del cambio medido | Alguna vista real no compila por anidamiento |
| SEC-S9 | Lo nuevo no abre huecos | Matriz de ataques con el contexto en cabeceras (cabecera ausente, de otra página, en la URL, reflejada); logout y revocación en todos los nodos; tombstones de otro ámbito rechazados; matriz de autorización con las vistas nuevas | Cualquiera falla |
| H-MODULE-BUDGETS v3 | Lo nuevo no hace crecer el core | Core ≤ 8 144 B; cada módulo nuevo o ampliado ≤ 2 KiB | Algún presupuesto se supera |
| Informativas | Líneas de código por pantalla de the pilot application; bytes en HTTP/1.1; coste del store delegado; huecos de the pilot application | Pasos 1, 3, 7 | Sin veredicto |
| Regresión | Nada de lo verificado empeora | H-INTERACTIVE v2 y B-C, H-WIRE-A, H-WIRE-D, H-DASH, H-SNAPSHOT, H-NO-CLIENT-COMPUTE, H-FORMS, H-MULTI, SEC-CACHE, H-STREAM-SAFE (con envío activado), H-CSS-CRITICAL, H-AUTHZ-MATRIX, H-I18N-BASE, H-RESUME, H-NO-DUP, ASEF = 0, todas las suites | Cualquiera falla |

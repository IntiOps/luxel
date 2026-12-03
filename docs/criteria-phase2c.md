# Frozen criteria — Sprint 11 (Phase 2): final name and security assurance

- **Source:** the Sprint 11 brief, section "Criterios congelados del Sprint 11" and the tie rule of
  its Step 0 (verbatim copy).
- **Freeze date:** 2026-12-01
- **Freeze commit:** `716977a6d04365b853800fba96858ef04948f43e`

These criteria are not modified after the freeze commit. Objections go to the sprint report, under
"Criterios cuestionados". `docs/criteria.md` (Phase 0), `docs/criteria-phase1a.md` to
`docs/criteria-phase1e.md` (Sprints 4–8), `docs/criteria-phase2a.md` (Sprint 9) and
`docs/criteria-phase2b.md` (Sprint 10) are not touched.

## Regla de empate (Sprint 11)

REGLA DE EMPATE (nueva, solo desde este sprint, nunca retroactiva): en los
criterios de TIEMPO, una diferencia de hasta ±3 % entre medianas es EMPATE.
Donde un criterio dice "igual o mejor" o "no supera", un empate cuenta como
cumplido; donde dice "mejor" o "supera", un empate cuenta como no cumplido.
Los criterios de bytes no tienen margen.

## Criterios congelados del Sprint 11

| ID | Hipótesis | Medición | Se refuta si… |
|---|---|---|---|
| H-RENAME | Luxel sustituye a Aegis sin romper nada | Todas las suites en verde; 0 apariciones de "aegis" fuera de la lista del histórico; create-luxel genera una app que pasa H-CREATE; tamaños del core, módulos y cable iguales o explicados | Alguna suite falla, aparece "aegis" fuera del histórico, create-luxel falla, o un tamaño cambia sin explicación |
| H-PROVENANCE | Lo construido es lo entregado | Dos builds limpios en dos entornos idénticos byte a byte; manifiesto firmado; luxel-host no arranca con un archivo manipulado, quitado o añadido (incluidas las páginas estáticas); el navegador recibe los hashes del manifiesto; un build revocado deja de aceptar sus tokens de vista y de formulario en todos los nodos | Cualquiera falla |
| SEC-STATIC-REVIEW | El login estático no deja huecos tras la revisión | El load de una vista estática no puede acceder a sesión, usuario, scopes ni roles (error del compilador o de luxel check); política de navegadores documentada y comprobada; mitigación del bloqueo por cuenta disponible y probada; límites del almacén de nonces probados; ningún hallazgo del equipo rojo sobre el login sin corregir | Cualquiera falla |
| H-READ-H2 v2 | Sin id de evento, las lecturas detrás de HTTP/2 no cuestan más que la mejor alternativa | Bytes en el cable (Caddy, TLS, HTTP/2), segunda petición: búsqueda, ordenación y página de /transactions | Alguna > 1,0 × la mejor alternativa |
| SEC-READ | Separar lecturas de escrituras no abre huecos | Una lectura que escribe → error del compilador y, en ejecución, sin efecto; las lecturas pasan autorización, scopes, límites y contexto; repetir una lectura no produce efectos; si se implementa GET: sin CSRF, sin caché compartida de datos, sin datos en la URL ni en los logs | Cualquiera falla |
| H-SPEC | VSA está especificado y cada requisito se comprueba | Spec 0.9 con gramática formal, máquina de estados y consideraciones de seguridad; cada MUST con al menos un fixture; la prueba de capacidades pasa | Algún MUST sin fixture, o la prueba de capacidades falla |
| SEC-FUZZ-DIFF | Las tres implementaciones del protocolo coinciden | ≥ 10 millones de entradas sin discrepancias; ≥ 8 h de fuzzing guiado sin fallos abiertos | Alguna discrepancia o fallo sin corregir al cierre |
| H-MUTATION | Los tests de seguridad detectan cambios en el código crítico | Puntuación de mutaciones en los módulos críticos | < 85 % de mutantes muertos, o un superviviente en una comprobación de seguridad sin test añadido |
| H-REDTEAM | Un atacante con el modelo de amenazas no deja huecos abiertos | Hallazgos por severidad | Algún hallazgo alto o crítico sin corregir al cierre |
| H-SUPPLY | La cadena de suministro está controlada | Runtime con 0 dependencias; npm audit sin altas ni críticas; SBOM; informes de secretos y de referencias internas completos; SECURITY.md | Cualquiera falla |
| H-EXTERNAL-REVIEW | Un tercero revisa la seguridad | Paquete de revisión listo; la revisión la contrata el responsable | Lo decide el responsable (PENDING si no se ha hecho) |
| H-MODULE-BUDGETS v5 | Nada hace crecer el core | Core ≤ 8 144 B; módulos ≤ 2 KiB | Algún presupuesto se supera |
| Informativas | Coste de verificar la procedencia; ADR de GET; ADR del CSRF; mutantes supervivientes; huecos de the pilot application | Pasos 2, 4, 6, 8, 9 | Sin veredicto |
| Regresión | Nada de lo verificado empeora (con la regla de empate en los tiempos) | Todos los criterios verificados de los Sprints 5–10 (H-DEFAULTS, H-PILOT v2, H-PUBLIC-STATIC, H-CREATE, H-DEV-RELOAD, H-ERRORS, H-WIRE-A v2, H-WIRE-D, H-DASH, H-INTERACTIVE v2 y B-C, H-CSS-CRITICAL…) y todas las suites | Cualquiera falla |

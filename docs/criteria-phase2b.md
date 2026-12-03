# Frozen criteria — Sprint 10 (Phase 2): developer experience and static public views

- **Source:** the Sprint 10 brief, section "Criterios congelados del Sprint 10" (verbatim copy).
- **Freeze date:** 2026-11-30
- **Freeze commit:** `026bb0b6496bab396a60728ce0a63c0bc1017f65`

These criteria are not modified after the freeze commit. Objections go to the sprint report, under
"Criterios cuestionados". `docs/criteria.md` (Phase 0), `docs/criteria-phase1a.md` to
`docs/criteria-phase1e.md` (Sprints 4–8) and `docs/criteria-phase2a.md` (Sprint 9) are not touched.

## Criterios congelados del Sprint 10

| ID | Hipótesis | Medición | Se refuta si… |
|---|---|---|---|
| H-WIRE-A v2 | Con la cabecera corta, una actualización del escenario A no cuesta más bytes que las baselines JSON | Bytes por transferencia en HTTP/1.1 (bytes-only) y en HTTP/2 (en el cable, segunda petición), frente a la mejor baseline JSON | HTTP/1.1 > 1,0 × la mejor baseline JSON (HTTP/2 informativo) |
| H-PUBLIC-STATIC | Una vista pública sin datos de usuario cuesta lo que una página estática y no abre huecos | CPU por vista del login de Aegis frente al login de Next.js de the pilot application; sin Set-Cookie ni sesión antes del éxito; cacheable como pública | CPU > 1,0 × Next.js, se crea una sesión antes del login, o falla algún test de SEC-S10 |
| SEC-S10 | Lo nuevo no abre huecos | Login sin sesión: sin Origin o Fetch Metadata válidos, sin cabecera propia, token caducado, reutilizado, de otro formulario o manipulado → rechazado; sin fijación de sesión (id nuevo tras el login); sin enumeración de usuarios (misma respuesta y tiempo similar); rate limit global del login; cabecera antigua rechazada; errores del modo desarrollo escapados; aegis dev no arranca con AEGIS_ENV=production | Cualquiera falla |
| H-CREATE | create-aegis genera una app segura que funciona sin tocar nada | De la app generada: npm install, build, aegis check sin errores, E2E en verde, las 10 cabeceras de seguridad de H-DEFAULTS y ASEF = 0, con los comandos documentados y sin edición manual | Algún paso falla o requiere editar algo |
| H-DEV-RELOAD | El ciclo de desarrollo es rápido | Del guardado a la página recargada, al cambiar una vista, un handler y el CSS (p95, laboratorio y piloto de the pilot application); build completo frío | Recarga p95 > 500 ms o build completo > 30 s |
| H-ERRORS | Los errores típicos de quien viene de React se explican | Al menos 20 casos, cada uno con diagnóstico (código, archivo:línea:columna, explicación y alternativa) | Menos de 20 casos, o alguno sin diagnóstico útil |
| H-DX-AGENT | La documentación basta para construir vistas reales | Un agente nuevo, solo con docs/guide y create-aegis, construye las 3 vistas especificadas que pasan aegis check y su E2E, sin leer packages/ | Alguna vista no se completa, o necesita leer el código del framework |
| H-DX-EXTERNAL | Un desarrollador de React externo construye una vista sin ayuda | Protocolo preparado en este sprint; la sesión la dirige el responsable: 1 vista con formulario y tabla en ≤ 2 h, con ≤ 2 intervenciones | Lo decide el responsable (PENDING si no se ejecuta en este sprint) |
| H-PILOT v2 | El the pilot application en Aegis supera al the pilot application actual en Next.js en todas las pantallas comparables | Igual que H-PILOT (ADR-045), con el login estático | Interactividad > 0,8 × Next.js, FVP > 1,0 ×, JS > 0,25 × o CPU > 1,0 × en alguna pantalla comparable |
| H-MODULE-BUDGETS v4 | Lo nuevo no hace crecer el core | Core ≤ 8 144 B; módulos nuevos o ampliados ≤ 2 KiB | Algún presupuesto se supera |
| Informativas | Huecos de la documentación encontrados por el agente; tiempos de build y recarga; bytes en HTTP/2 | Pasos 3, 6, 8 | Sin veredicto |
| Regresión | Nada de lo verificado empeora | H-DEFAULTS, H-INTERACTIVE v2 y B-C, H-WIRE-D, H-DASH, H-CSS-CRITICAL, H-SNAPSHOT, H-NO-CLIENT-COMPUTE, H-FORMS, H-MULTI, SEC-CACHE, H-STREAM-SAFE, H-SESSION-CONTRACT, H-RESTART, H-PROD-CONFIG, H-TOMBSTONE, H-AUTHZ-MATRIX, H-I18N-BASE, H-RESUME, H-NO-DUP, ASEF = 0, todas las suites | Cualquiera falla |

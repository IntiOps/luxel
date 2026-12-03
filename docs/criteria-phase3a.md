# Frozen criteria — Sprints 13–14 (Phase 3a): agents, receipts, audit, OIDC and passkeys

- **Source:** the Sprints 13–14 brief ("LUXEL — SPRINTS 13 y 14 (v0.2.0 y v0.3.0), en segundo plano: agentes,
  recibos, auditoría, OIDC y passkeys"), its table "Criterios congelados de los Sprints 13–14" (verbatim copy)
  and, as its Step 0 asks, the Sprint 12 rules for ties, runs and budgets (verbatim from
  `docs/criteria-phase2d.md`, rules 3–5).
- **Freeze date:** 2026-12-02
- **Freeze commit:** `827a6901dd5e3acb17f28773255724fcd8754f63`

These criteria are not modified after the freeze commit. Objections go to the sprint reports, under
"Criterios cuestionados". `docs/criteria.md` and `docs/criteria-phase1a.md` to `docs/criteria-phase2d.md` are not
touched.

## Reglas del Sprint 12 que se mantienen (literal, `docs/criteria-phase2d.md`)

3. Regla de empate (como en el Sprint 11): en criterios de tiempo que
   comparan dos medianas, ±3 % es empate; "igual o mejor" lo cuenta como
   cumplido, "mejor" como no cumplido. En los umbrales absolutos y en los
   bytes no hay margen.
4. Regla estadística (nueva): toda serie de tiempo con veredicto tiene ≥ 20
   ejecuciones por objetivo; se reportan p50, p75, p95 e intervalo de
   confianza del 95 % de la mediana (bootstrap). El veredicto usa la mediana.
5. Presupuesto de módulos (redacción corregida): core ≤ 8 144 B; cada módulo
   NUEVO o AMPLIADO en el sprint ≤ 2 KiB. Canvas está congelado (Gate 2) y no
   cuenta.

## Criterios congelados de los Sprints 13–14

| ID | Hipótesis | Medición | Se refuta si… |
|---|---|---|---|
| H-AGENT | Un agente opera la app solo con el MCP generado, con las mismas garantías que una persona | Un agente completa las tareas del laboratorio y de create-luxel solo por MCP; la matriz de autorización completa enviada por MCP da el mismo resultado que por la interfaz; idempotencia (20 llamadas paralelas → 1 efecto); token de agente revocado → rechazado en 3 nodos | Alguna tarea no se completa, alguna combinación no autorizada produce efecto por MCP, o falla la idempotencia o la revocación |
| SEC-MCP | El MCP no abre huecos | Entradas fuera del esquema, ids de otro ámbito, versión antigua, herramienta no declarada, token de otro usuario o caducado → rechazados sin efecto; respuestas marcadas como dato no confiable; confirmación humana obligatoria donde se declara | Cualquiera falla |
| H-RECEIPT | Los recibos prueban lo que el servidor envió | Recibo verificable y ligado a su evento; cambiar un valor, la plantilla, la versión o la firma → la verificación falla; coste por vista con recibo | Alguna manipulación pasa la verificación, o el coste supera 1 ms p50 por vista |
| H-AUDIT | El informe de auditoría coincide con la realidad | luxel audit de todas las vistas del laboratorio y de create-luxel; comparación automática con la matriz de autorización y la exposición MCP | Alguna discrepancia |
| H-OIDC | El login OIDC es correcto y los tokens no salen del servidor | Flujo completo con Keycloak; refresh rotado; logout y back-channel logout en 3 nodos; ningún token de OIDC en el navegador, en los logs ni en la página | Cualquiera falla |
| SEC-OIDC | Los ataques conocidos a OIDC fallan | alg none o no permitido, firma con otra clave, aud, iss o azp incorrectos, caducado o futuro, nonce repetido, state ausente o cambiado, mix-up de IdP, redirect_uri abierto, code reutilizado, PKCE ausente o incorrecto, JWKS manipulado → rechazados | Cualquiera falla |
| H-PASSKEY | Las passkeys funcionan sin lógica de la app en el navegador | Registro y login en Chromium (autenticador virtual); verificación en el servidor; módulo passkey ≤ 2 KiB; ASEF = 0 | Cualquiera falla |
| H-REDTEAM-2 | Lo nuevo no deja huecos altos | Hallazgos del equipo rojo sobre MCP, recibos, OIDC y passkeys | Algún hallazgo alto o crítico sin corregir al cierre |
| H-MUTATION-2 | Los tests cubren el código crítico nuevo | Mutaciones en oidc, recibos y la autorización del MCP | < 85 % de mutantes muertos, o un superviviente en una comprobación sin test ni justificación |
| H-MODULE-BUDGETS v7 | Lo nuevo no hace crecer el core | Core ≤ 8 144 B; módulos nuevos o ampliados ≤ 2 KiB | Algún presupuesto se supera |
| Regresión | Nada de lo verificado empeora | Todos los criterios verificados hasta el Sprint 12 y todas las suites | Cualquiera falla |

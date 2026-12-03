# Frozen criteria — Sprint 12 (Phase 2): indisputable measurements, security debt and v0.1 ready to publish

- **Source:** the Sprint 12 brief ("LUXEL — SPRINT 12 (Fase 2): mediciones indiscutibles, deuda de
  seguridad y v0.1 lista para publicar"), the table "Criterios congelados del Sprint 12" and the rules
  of its Step 0 (verbatim copy).
- **Freeze date:** 2026-12-01
- **Freeze commit:** `d557d7c607e21bf74f9622d048e905f426758fec`

These criteria are not modified after the freeze commit. Objections go to the sprint report, under
"Criterios cuestionados". `docs/criteria.md` (Phase 0), `docs/criteria-phase1a.md` to
`docs/criteria-phase1e.md` (Sprints 4–8), `docs/criteria-phase2a.md` (Sprint 9),
`docs/criteria-phase2b.md` (Sprint 10) and `docs/criteria-phase2c.md` (Sprint 11) are not touched.

## Reglas (Paso 0 del Sprint 12)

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
6. Tests de seguridad protegidos: no se modifican aserciones de
   tests/security ni docs/criteria*; adaptaciones en commits aparte, en
   "Cambios en tests de seguridad". Tests nuevos, sí.
7. the benchmark machine aislado para las series de tiempo; nada más corre durante
   ellas (ni fuzzing, ni mutaciones, ni ComfyUI). Registrado y restaurado.
   No borres nada sin permiso. No hagas push ni publiques nada.
8. The pilot application: solo lectura (git archive en commits fijos, seed sintético, sin
   secretos ni datos reales).

## Criterios congelados del Sprint 12

| ID | Hipótesis | Medición | Se refuta si… |
|---|---|---|---|
| H-PAINT-REAL | Con métricas del navegador, Luxel pinta igual o antes que la mejor alternativa con la misma configuración, y mucho antes que el the pilot application actual | FCP y LCP p50 (≥ 20 ejecuciones) y filmstrip; escenario A frente a las variantes de control; the pilot application frente al the pilot application actual en Next.js | Escenario A: FCP > la mejor variante de control (con regla de empate); the pilot application: LCP > 0,5 × el the pilot application actual en alguna pantalla comparable |
| H-TASK | Una tarea real se completa antes en Luxel | Tiempo de tarea p50 (≥ 20 ejecuciones), resultado visible comprobado | The pilot application: > 0,8 × el the pilot application actual en alguna tarea; laboratorio: > la mejor variante de control (con regla de empate) |
| H-NEXT-RSC | Luxel supera también a un Next.js bien optimizado en lo que importa para aplicaciones de negocio | 3 pantallas de the pilot application: JS descargado, tiempo de tarea, LCP y CPU total por vista frente a the pilot's Next.js baseline (not published) | JS > 0,25 ×, o tiempo de tarea, LCP o CPU total peor que Next.js RSC (con regla de empate en los tiempos) |
| H-TOTAL-COST | El sistema completo cuesta menos con Luxel | CPU por vista de frontend + backend + base de datos, the pilot application en Luxel frente al the pilot application actual | > 1,0 × en alguna pantalla comparable |
| SEC-MARKUP | La comprobación estructural no tiene bypass conocidos | Corpus completo (S11-8, mXSS, vectores públicos) rechazado o neutralizado; fuzzing diferencial frente al analizador del navegador sin discrepancias en lo aceptado; regex de seguridad eliminadas | Algún vector pasa, alguna discrepancia, o quedan regex de seguridad |
| SEC-S12 | La deuda conocida está cerrada | RT-6 (límite en cargas, global con 3 nodos), RT-13 (normalización), Host obligatorio en producción, cargas sin política → error del compilador, id de evento en lectura → error claro, dependencias con hash en la procedencia; tests de cada uno | Cualquiera falla |
| H-REPRO-CROSS | El build es reproducible entre plataformas | Mac arm64 y contenedor x86_64, mismo commit: todos los archivos idénticos byte a byte, incluido el manifiesto | Algún archivo difiere |
| H-RELEASE-READY | La v0.1 se puede publicar con seguridad | Árbol exportado: 0 secretos reales y 0 referencias internas; licencia y archivos de comunidad presentes; todos los paquetes se empaquetan con metadatos; create-luxel desde los tarballs 0.1.0 pasa H-CREATE; workflows de CI y publicación presentes y comprobados en local (o lo no comprobable explicado) | Cualquiera falla |
| H-DOCS-SITE | La web de documentación es una prueba de Luxel | Construida con Luxel; cabeceras de H-DEFAULTS; ASEF = 0; suite a11y en verde | Cualquiera falla |
| H-MODULE-BUDGETS v6 | Lo nuevo no hace crecer el core | Core ≤ 8 144 B; módulos nuevos o ampliados ≤ 2 KiB | Algún presupuesto se supera |
| H-DX-EXTERNAL | Un desarrollador externo construye una vista sin ayuda | Resultados del responsable en docs/dx-external/ | Lo decide el responsable (PENDING si no hay resultados) |
| H-EXTERNAL-REVIEW | Un tercero revisa la seguridad | La contrata el responsable | Lo decide el responsable (PENDING si no se ha hecho) |
| Informativas | FVP antiguo junto a FCP y LCP; latencia de interacción (Event Timing); coste de la comprobación estructural en el compilador y en el host | Pasos 1, 2, 5 | Sin veredicto |
| Regresión | Nada de lo verificado empeora | Todos los criterios verificados de los Sprints 5–11 y todas las suites (security, fuzz-regressions, mutation corpus incluidos) | Cualquiera falla |

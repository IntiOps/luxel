# Frozen criteria — Sprint 12.1 (Phase 2): links, the inline-CSS budget and H-NEXT-RSC's paint

- **Source:** the Sprint 12.1 brief ("Antes de seguir con los Sprints 13–14: SPRINT 12.1 (corto)"), its criteria
  table (verbatim copy) and, as it asks, the Sprint 12 rules (verbatim from `docs/criteria-phase2d.md`, rules 3–8).
- **Freeze date:** 2026-12-02
- **Freeze commit:** `cc9a7541caeedfb3d7f0f333d8ee5ce41f162f15`

These criteria are not modified after the freeze commit. Objections go to the sprint report, under "Criterios
cuestionados". `docs/criteria.md`, `docs/criteria-phase1a.md` to `docs/criteria-phase2d.md` and
`docs/criteria-phase3a.md` (Sprints 13–14, paused, unchanged) are not touched.

## Reglas del Sprint 12 (literal, `docs/criteria-phase2d.md`)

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

## Criterios congelados del Sprint 12.1

| ID | Medición | Se refuta si… |
|---|---|---|
| H-LINK | La web de documentación navega con <a href> sin JavaScript; un crawler (sin JS) llega a las 22 páginas desde la portada; un href desde datos sigue siendo error del compilador | Cualquiera falla |
| H-INLINE-BUDGET | LCP de las pantallas de the pilot application y del escenario A con el nuevo límite frente al de 4 KB | Algún LCP empeora (regla de empate) |
| H-NEXT-RSC-LCP | LCP de agencias y del detalle de agencia frente a Next.js RSC | > 1,0 × (regla de empate) |
| Regresión | Todos los criterios verificados y todas las suites | Cualquiera falla |

# Aegis Framework — Propuesta reformulada v0.2.1 y plan de ejecución

Nov 29, 2026 · the Luxel authors

## Resumen

Aegis v0.2.1 investiga una hipótesis arquitectónica, **SAVPA**: la interfaz se compila como artefacto inmutable, la proyecta un runtime universal que no contiene código de ninguna app y solo el servidor la ejecuta. VSA es el contrato; Aegis DOM y Aegis Visual son dos líneas de proyección con el mismo rango.

Qué cambia respecto a v0.2 (detalle en la pestaña *Revisión crítica*):

- **La identidad se define por siete propiedades Zero-Exposure verificables**, no por la tecnología de pintado.
- **Aegis Visual (Canvas) vuelve a ser línea principal de I+D**, evaluada por perfil y caso de uso, con HTML-in-Canvas como vía a investigar.
- **El runtime universal pasa a ser hipótesis central** (H-UNIVERSAL-RUNTIME) y se prueba ya en la Fase 0 con una segunda mini-app.
- **La seguridad se clasifica** en riesgos eliminados, reducidos, trasladados, sin cambio e introducidos, con verificación en el build.
- **Los criterios de refutación se corrigen:** amortización en lugar de bytes absolutos, H-DELTA dividida, cuatro niveles de atacante y capacidades en el protocolo.
- **Cuatro escenarios cerrados (A–D)** y gates por activo, con un NO-GO global definido de antemano.
- **Se añade el estado del arte** con fuentes primarias.

## Tesis: SAVPA

**Hipótesis SAVPA (Server-Authoritative Visual Projection Architecture):** es posible distribuir interfaces como artefactos compilados, inmutables y cacheables, proyectados por un runtime universal sin código específico de la app, con el servidor como único ejecutor y sin estado de sesión en la instancia. Y hacerlo con menos código, menos exposición y menos trabajo por sesión que los modelos actuales, en al menos uno de los escenarios A–D.

SAVPA es el nombre de una hipótesis, no de un paradigma demostrado. Lo que **no** afirma:

- Que Canvas, WASM o la ofuscación protejan datos frente a quien controla el navegador.
- Que la ausencia de DOM sea un control de autorización.
- Que sea más ligero que HTML plano en formularios simples.

### Estado del arte

Comparación por dimensiones arquitectónicas. "App JS" indica si el cliente descarga código ejecutable específico de cada aplicación.

| Tecnología | Unidad de distribución | Unidad de actualización | Autoridad de estado | Conexión persistente | Estructura cacheable en CDN | App JS | Multicliente |
| --- | --- | --- | --- | --- | --- | --- | --- |
| React SPA | Bundle JS de la app | Estado local + API | Cliente y servidor | No | Sí (bundle) | Sí | No |
| React Flight (RSC) | Payload de árbol + chunks cliente | Payload serializado | Servidor + componentes cliente | No (streaming) | Parcial | Sí, en componentes cliente | No |
| HTMX / Hotwire | HTML + runtime genérico | Fragmento HTML | Servidor | No (opcional) | No (HTML por petición) | No por defecto, pero permite eval | No |
| Phoenix LiveView | HTML + partes estáticas | Diff de partes dinámicas | Proceso con estado por sesión | Sí (WebSocket) | No (estáticas por socket) | No (runtime genérico + hooks) | No |
| Blazor Server | HTML + runtime | Diff de render | Circuito en memoria del servidor | Sí (SignalR) | No | No (hasta interop JS) | No |
| Remote DOM (Shopify) | Código de extensión en sandbox | Mutaciones del árbol | Sandbox cliente | No | No | Sí, aislado | Sí (hosts JS, Kotlin, Swift) |
| SDUI (Airbnb GP) | Apps nativas + respuesta de API | Respuesta de secciones | Servidor | No | No | Sí (app nativa) | Sí |
| Adaptive Cards | JSON + renderer del host | Tarjeta completa | Host / servidor | No | Posible | No (prohibido por diseño) | Sí |
| Flutter Web | App compilada + motor wasm | Frame de la app | Cliente | No | Sí | Sí | Sí |
| Rive | Archivo `.riv` + runtime | Entradas de máquina de estados | Cliente | No | Sí | No (para animación) | Sí |
| X11 / RDP / VNC | Comandos de dibujo o píxeles | Regiones o comandos | Servidor (app remota) | Sí | No | No | Sí |
| **Aegis (objetivo)** | Manifiesto + atlas + runtime universal | Delta de slots y estados | Servidor | No | Sí | No (verificado en build) | Objetivo de F2 |

Fuentes y matices de cada fila en la sección *Fuentes* y en la pestaña *Revisión crítica*. Las celdas son una simplificación: varias tecnologías admiten modos alternativos.

**Lectura:** la celda vacía que Aegis intenta ocupar combina estructura cacheable en CDN, cero código de la app y ninguna conexión persistente. LiveView es el pariente más cercano en la mecánica (separar estático y dinámico en compilación), y Adaptive Cards lo es en la filosofía (sin código de autor, multicliente).

## Propiedades Zero-Exposure verificables

Zero-Exposure UI deja de ser una promesa y pasa a ser un conjunto de siete propiedades que el build y los tests comprueban. **Minimizar exposición no es lo mismo que dar confidencialidad:** todo lo que el usuario ve está al alcance de quien controla el navegador.

| Propiedad | Definición y alcance | Excepciones | Amenaza que aborda | Verificación | Incumplimiento | Límite |
| --- | --- | --- | --- | --- | --- | --- |
| Zero Business Logic Exposure | Ninguna regla de negocio (autorización, límites, cálculo de saldo) en artefactos públicos | Pistas de formato declaradas en el manifiesto (`decimal`, longitud máxima), nunca autoritativas | Ingeniería inversa y evasión de reglas | El contrato privado vive en un paquete solo de servidor; el build falla si sus símbolos aparecen en la salida pública | Cualquier símbolo o regla privada en un artefacto público | Las respuestas de error revelan reglas por prueba y error |
| Zero Application-Specific Executable Code | El JS entregado es idéntico (mismo hash) para toda app con el mismo perfil de capacidades; manifiestos y atlas nunca se interpretan como código | Extensiones genéricas firmadas, declaradas en el perfil, nunca específicas de una app | XSS por datos, cadena de suministro por app | Hash idéntico entre apps; CSP `script-src` con un único hash; `require-trusted-types-for 'script'` + `trusted-types 'none'`; el validador rechaza campos desconocidos | Hash distinto por app o cualquier script adicional | La estructura de presentación sigue expuesta, ahora como datos |
| Zero Persistent Sensitive Client State | El runtime no escribe en localStorage, sessionStorage, IndexedDB ni Cache Storage | Preferencias no sensibles con opt-in (idioma) | Robo de datos tras la sesión, equipos compartidos | Análisis estático del runtime + test e2e que inspecciona el almacenamiento | Cualquier escritura de datos de contexto | No cubre memoria, capturas de pantalla ni historial |
| Zero Per-Session Visual Generation | Ningún recurso visual se genera en servidor por usuario o sesión | Ninguna en v0.x | Coste por sesión, datos privados en CDN | Recursos visuales solo como salida del build con hash; las respuestas dinámicas son `no-store` | Cualquier recurso visual con datos de usuario | — |
| Zero Mandatory Persistent Connections | Toda operación funciona con HTTP request/response | Transportes opcionales futuros (SSE, WebSocket) como capacidad | Sticky sessions, límites de escalado | Suite e2e solo con transporte HTTP; test de varias instancias | Una función que exige conexión persistente | Sin push: requiere sondeo |
| Minimal Semantic Exposure | El DOM y el árbol de accesibilidad solo contienen lo visible o lo necesario para la accesibilidad; ningún id interno, ruta ni metadato de negocio | El perfil Accessible expone lo visible de forma legible por máquina, por diseño | Scraping estructural genérico, fuga de metadatos | Snapshot del DOM y del árbol de accesibilidad frente a un inventario permitido que deriva de la IR | Un nodo o atributo que no deriva de la IR | Reduce la legibilidad por máquina, no la información disponible |
| Server-Authoritative Execution | Toda transición autoritativa ocurre y se valida en servidor | Estados visuales locales (hover, foco, edición) | Manipulación del cliente, peticiones directas | Matriz de seguridad ejecutada sin runtime (H-SEC-EQ) | Un ataque de la matriz tiene éxito | Es convencional; Aegis lo hace estructural (endpoint único, contrato de eventos) |

Cada build publica el estado de las siete propiedades (PASS / FAIL). Solo se comunican como propiedades de Aegis las que estén en PASS.

## Hipótesis falsables

Cada hipótesis tiene un criterio de refutación fijado antes de medir y el activo al que afecta. Si se refuta, cae ese activo o esa afirmación, no el proyecto entero (ver los gates en *Plan por fases*). Los umbrales son una propuesta y se congelan al empezar la Fase 0.

### Núcleo de valor

| ID | Hipótesis | Medición | Se refuta si… | Activo | Fase |
| --- | --- | --- | --- | --- | --- |
| H-PROTO | El contrato funcional (eventos, entradas, estados, slots) es idéntico para todos los renderers; las diferencias viven solo en capacidades opcionales | Mismos fixtures para todos los renderers; el servidor no tiene ramas por renderer | Un renderer exige otro contrato de eventos u otro modelo de estado, o el servidor necesita saber qué renderer hay | VSA | 0 |
| H-RUNTIME-SHARING | Dos o más apps funcionalmente distintas usan un runtime con hash idéntico y 0 bytes de JS específico de app (incluye la antigua H-UNIVERSAL-RUNTIME como caso extremo) | SHA-256 del runtime en cada app; bytes de JS por app | Hash distinto o algún byte ejecutable específico de app | Runtime universal | 0 |
| H-AMORTIZATION | El coste fijo (runtime, manifiesto, atlas) se amortiza; existe un punto de equilibrio frente a HTMX | Curva de bytes por sesión según el número de actualizaciones, en frío y en caliente | No hay equilibrio con 20 actualizaciones o menos por sesión, en caliente, en ningún escenario A–D | VSA, atlas | 0 (A y D), 1 (B y C) |
| H-DELTA-ABS | Un cambio de saldo cabe en menos de 50 B de payload de aplicación | Bytes del array de delta | ≥ 50 B (casi tautológica; solo informativa) | VSA | 0 |
| H-DELTA-REL | El mensaje completo (envelope, versión, token, cabeceras HTTP) es menor que la respuesta HTMX equivalente | Bytes en wire medidos con HAR | ≥ HTMX, o diferencia < 10 % (inmaterial frente a las cabeceras) | VSA | 0 |
| H-EXPOSURE | El build detecta y bloquea categorías de fuga | Corpus de 20 o más fugas sembradas: secretos, URLs internas, símbolos privados, HTML o JS en datos | Detección < 100 % en las categorías declaradas como cubiertas | Compilador | 1 |
| H-VISUAL-CONSISTENCY | Píxeles, zonas y árbol semántico derivan de la misma IR y coinciden | Test automático: el centro de cada zona cae en su región pintada y su nodo semántico tiene el mismo nombre y estado | Una discrepancia que el build no detecta | Compilador, renderers | 1 |
| H-COMPILE | Compilar reduce la CPU de primera proyección en cliente y la CPU por inicialización de vista en servidor | Trazas de CPU en Chromium y en servidor, frente a HTMX y Astro SSR | Sin reducción medible frente a ninguna de las dos | Compilador | 3 |
| H-MULTICLIENT | El mismo manifiesto se proyecta en web y en un cliente nativo sin duplicar la lógica de negocio | Prueba de concepto nativa | Requiere un contrato de eventos distinto | VSA | 2 |

### Proyección visual (Aegis Visual)

| ID | Hipótesis | Medición | Se refuta si… | Activo | Fase |
| --- | --- | --- | --- | --- | --- |
| H-CANVAS-A11Y | Evaluada por perfil. Accessible: tarea completa con NVDA o VoiceOver, zoom al 200 %, forced-colors, autocompletado. Pure: criterios de kiosco | Checklist manual + Playwright | Fallo en Accessible: Visual no es apto para servicios al consumidor en esa variante. No afecta a VSA ni a Aegis DOM | Renderer Canvas | 0 |
| H-HTML-IN-CANVAS | HTML-in-Canvas permite que Aegis Visual cumpla Accessible conservando el estampado | Prototipo en navegadores que lo soporten | No cumple, o exige reconstruir todo el DOM visual | Renderer Canvas | 1 (exploratoria) |
| H-TAMPER | Aegis Visual eleva el coste de la manipulación en el nivel L1 (ver la tabla de niveles) | Scripts por nivel de atacante | No hay ventaja en L1: se retira la afirmación | Renderer Canvas | 0 |
| H-COMPOSITION | DOM y Canvas coexisten en una vista con foco, hit testing y árbol de accesibilidad continuos | E2E de tabulación y lector de pantalla a través de la frontera | Orden de foco o árbol incoherente sin solución dentro del runtime | Runtime, renderers | 2 |

### Federación del runtime

| ID | Hipótesis | Medición | Se refuta si… | Activo | Fase |
| --- | --- | --- | --- | --- | --- |
| H-MULTICONTEXT | Una instancia gestiona varios contextos sin contaminación de estado, tokens ni eventos | Test de propiedades: eventos aleatorios en A nunca cambian B; las peticiones de A solo llevan tokens de A; desmontar libera memoria (heap snapshot) | Cualquier fuga entre contextos | Runtime | 1 (smoke test en 0) |
| H-CAPABILITY-PROFILES | Los builds por perfil reducen bytes sin bifurcar el protocolo | Bytes por perfil frente al build completo; mismos fixtures de conformidad | Ahorro < 20 % y < 1 KiB Brotli, o algún perfil necesita fixtures propios | Runtime | 2 |
| H-FEDERATION | Apps y runtime evolucionan y se despliegan por separado sin romper la compatibilidad | Matriz de manifiestos N y N+1 frente a runtimes N y N+1 | Una versión menor rompe un manifiesto existente, o la degradación no es la declarada | VSA, runtime | 2 |
| H-GOVERNANCE | Compartir el runtime reduce los artefactos ejecutables que hay que auditar y el tiempo de parcheo | ASEF, IEC y entradas de SBOM en el escenario D; tiempo para parchear todas las apps. Contramétrica obligatoria: apps afectadas por una vulnerabilidad del runtime | Reducción < 50 % frente a la baseline, o parcheo no más rápido | Runtime | 3 |

### Convencionales y de conformidad

Se esperan en todas las implementaciones y se reportan así:

- **H-SEC-EQ:** con el runtime omitido, el gateway rechaza toda la matriz de ataques (Fase 0).
- **H-SCALE:** una vista iniciada en la instancia A opera en la B sin sticky sessions (Fase 1).
- **H-RUNTIME:** presupuesto Brotli por módulo como objetivo experimental: core ≤ 3 KiB, transporte ≤ 0,5, renderer DOM ≤ 1,5, renderer Canvas ≤ 3, puente semántico ≤ 1,5; las extensiones se miden aparte. Superarlo no bloquea un gate si la causa es seguridad, accesibilidad o corrección.
- **H-COST:** igual funcionalidad, seguridad y backend, con el coste desglosado en renderer, protocolo, CDN, gateway, persistencia, infraestructura compartida y observabilidad. Una diferencia es material si supera el mayor de 10 % y 3 veces el coeficiente de variación entre 5 ejecuciones (Fase 3).
- **Test de conformidad IDLE:** cero llamadas a `requestAnimationFrame` y CPU casi nula en 10 s sin cambios. Es una propiedad binaria, no una hipótesis.

### H-PROTO: núcleo, capacidades y extensiones

- **Core:** mensajes, identificadores, estados, slots, zonas, eventos, versionado y errores. Obligatorio para todo renderer.
- **Capacidad:** identificador versionado (por ejemplo `render.canvas@1`, `input.ime@1`, `text.rtl@1`). El manifiesto declara las requeridas y las opcionales; el runtime declara las que ofrece.
- **Negociación:** si falta una requerida, la vista no se monta y aparece el fallback declarado. Si falta una opcional, se ignora con la degradación declarada.
- **Extensión legítima:** añade presentación o interacción local, se puede ignorar y no cambia eventos, entradas, estados autoritativos ni autorización.
- **Ruptura de independencia:** el servidor necesita saber qué renderer hay, el contrato de eventos cambia, o un renderer exige datos de negocio adicionales.

### H-AMORTIZATION: modelo de punto de equilibrio

Bytes por sesión con n actualizaciones, donde c es la tasa de acierto de caché de cada recurso (runtime R, manifiesto M, atlas A, HTML inicial S₀ o H₀, librería HTMX J), d̄ el tamaño medio del delta y f̄ el del fragmento HTML:

```latex
B_{Aegis}(n) = (1-c_R)R + (1-c_M)M + (1-c_A)A + S_0 + n\,\bar{d}
```

```latex
B_{HTMX}(n) = H_0 + (1-c_J)J + n\,\bar{f} \qquad n^{*} = \frac{B_{Aegis}(0) - B_{HTMX}(0)}{\bar{f} - \bar{d}}
```

Si el fragmento no es mayor que el delta, no hay punto de equilibrio. La reutilización entre apps solo reduce R y M dentro del mismo sitio, por el particionamiento de caché.

### H-TAMPER: niveles de atacante

| Nivel | Atacante | Ventaja esperada de Aegis Visual | Efecto en la seguridad de negocio |
| --- | --- | --- | --- |
| L1 | Automatización genérica (selectores, web-injects genéricos) | Posible: no hay DOM de negocio que seleccionar | Ninguno: el servidor valida igual |
| L2 | Conoce el framework | Desaparece: un único adaptador sirve para todas las apps Aegis (efecto monocultivo del runtime compartido) | Ninguno |
| L3 | Accede al runtime (hooks de `fillText` o `fetch`) | Ninguna | Ninguno |
| L4 | Controla el navegador | Ninguna | Ninguno |

Resistir la automatización no es seguridad de negocio. Además, H-RUNTIME-SHARING debilita H-TAMPER en L2: es una tensión de diseño, no una contradicción lógica. Los perfiles especializados no la resuelven: un adaptador L2 puede atacar la capa común del protocolo (mensajes VSA y fetch), que comparten todos los perfiles. Diversificar runtimes no sustituye a controles reales.

## Arquitectura v0.2

&#91;embedded content: arquitectura v0.2 · build, distribución, ejecución y proyección\]

Lo estático (manifiesto, plantilla SVG, runtime) sale del compilador y se sirve desde la CDN. Lo dinámico (estado, deltas, eventos) pasa siempre por el gateway, que es el único punto con autoridad. Los renderers son intercambiables porque solo consumen VSA.

### Paquetes v0.2

| Paquete | Responsabilidad | Dependencias en runtime |
| --- | --- | --- |
| `protocol` | Tipos, validadores y fixtures VSA | Ninguna |
| `compiler` | DSL → IR → manifiesto, SVG y contrato | Solo en build |
| `renderer-dom` | Proyección VSA en DOM semántico | Ninguna |
| `renderer-canvas` | Dos capas, hit testing, puentes de input y semántico | Ninguna |
| `gateway` | HTTP nativo, sesión, viewToken, routing de eventos | `pg` |
| `examples/secure-transfer` | Vista y servicio de negocio de referencia | — |

Los paquetes `ui`, `layout`, `atlas`, `security`, `transport` y `accessibility` de v0.1 se fusionan en estos seis. Se separarán solo si alguno crece lo bastante para justificarlo.

### Dos líneas de proyección

| Línea | Papel | Fortalezas | Condición para usarla en servicios al consumidor |
| --- | --- | --- | --- |
| Aegis DOM | Renderer de referencia; aísla el coste del protocolo | Accesibilidad nativa, autocompletado, traducción, SEO | Ninguna adicional |
| Aegis Visual | Línea principal de I+D: dos capas Canvas, estampado de plantillas, rectángulos sucios, exposición estructural mínima | Proyección idéntica al píxel, sin DOM de negocio, base para clientes no web | Pasar H-CANVAS-A11Y en el perfil Accessible; una de las vías a investigar es HTML-in-Canvas, sin que el protocolo dependa de ella |

Los perfiles se mantienen: **Accessible** (por defecto, obligatorio en servicios al consumidor) y **Pure** (kioscos y terminales controlados). Si Aegis Visual falla en Accessible, el informe dirá en qué escenarios sigue aportando valor en lugar de descartarlo globalmente.

HTML-in-Canvas es una propuesta del WICG que permite dibujar subárboles DOM interactivos y accesibles dentro de un canvas ([fuente](https://developer.chrome.com/docs/web-platform/html-in-canvas/concepts?hl=en)); el W3C TAG ha señalado que todavía necesita trabajo en accesibilidad ([fuente](https://lists.w3.org/Archives/Public/public-webapps-github/2026Aug/0154.html)). Encaja con Aegis Visual, pero reintroduce DOM dentro del canvas. Es decir, cambia exposición estructural mínima por accesibilidad, y ese intercambio hay que medirlo.

## Federación del runtime

Reutilizar el mismo artefacto ejecutable no implica compartir instancia, memoria, identidad, permisos, tokens ni estado de negocio. VSA puede habilitar una ejecución federada si desde la Fase 0 se fijan las diez restricciones del final de esta sección. La federación en sí se evalúa en F1–F3.

### Conceptos

| Concepto | Definición | Ejemplo |
| --- | --- | --- |
| Runtime Artifact | Archivo JS inmutable, identificado por hash, sin estado y agnóstico de la app | `runtime.core.[hash].js` |
| Runtime Instance | Una evaluación del artefacto dentro de un realm JS (documento, iframe o worker). Comparte heap y globals con todo lo que hay en ese realm | El runtime cargado en la página de banca |
| Execution Context | Unidad lógica montada en una instancia: una vista con su ciclo de vida, estado, namespace de eventos, binding de gateway y capacidades concedidas | Contextos "transfer" y "alertas" en la misma página |
| Visual Manifest | Datos inmutables de una vista: estados, zonas, slots y capacidades requeridas | `transfer.[hash].vsa.json` |
| Renderer | Módulo que proyecta el estado visual de un contexto o una región sobre una superficie | DOM, Canvas, nativo |
| Capability Profile | Conjunto versionado de capacidades que un build ofrece o que un manifiesto requiere | `finance-form@1` = core + DOM + `input.ime@1` |
| State Boundary | Ámbito dentro del cual se puede compartir estado de presentación. Por defecto, el contexto | Foco y edición en curso |
| Security Boundary | Frontera que impone el navegador, no el runtime: origen (política de mismo origen, cookies), sitio (aislamiento de procesos), iframe con `sandbox` | App de un socio en un iframe de otro origen |
| Deployment Boundary | Unidad que se versiona y despliega por separado | Runtime 1.3, manifiestos de la app A, contrato del gateway |

**Un Execution Context es aislamiento lógico, no de seguridad.** Todo el código de un realm puede leer el heap de todos sus contextos. Y como las cookies son por origen, dos contextos del mismo origen comparten identidad HTTP.

### Cuándo hace falta aislamiento real

| Situación | Mecanismo |
| --- | --- |
| Mismo dominio de confianza, misma identidad y mismo gateway | Varios contextos en una instancia (basta el aislamiento lógico) |
| Identidades o gateways distintos | Orígenes distintos |
| Distinto nivel de confianza (socio, tercero, contenido menos auditado) | Iframe de otro origen con `sandbox` y una instancia por iframe, con el mismo artefacto |
| Datos de distinta clasificación dentro de la organización (pagos frente a marketing) | Origen independiente |
| Trabajo pesado fuera del hilo principal | Worker. No es frontera frente a código del mismo origen |

Hay una ventaja específica: como los contextos solo aportan datos y no código, que varios equipos compartan realm es menos arriesgado que en microfrontends, donde el código de cada equipo se ejecuta en el mismo realm. El riesgo residual son los fallos del parser y del runtime.

### Niveles de federación

| Nivel | ¿Viable? | Frontera | Caché | Riesgo principal | Fase |
| --- | --- | --- | --- | --- | --- |
| 1. Runtime compartido por organización | Sí, con el mismo perfil | Despliegue central | Compartida solo dentro del mismo sitio (eTLD+1); entre sitios distintos se descarga una vez por sitio | Concentración de vulnerabilidades | 3 |
| 2. Especializado por dominio de negocio | Sí, como perfil de capacidades | Perfil | Por perfil | Fragmentación si los perfiles se alejan del core | 2 |
| 3. Versionado por host u origen | Sí: cada origen fija su versión | Origen | Por origen | La matriz de compatibilidad crece | 2 |
| 4. Independiente por aplicación | Siempre (caso degenerado) | App | Por app | Se pierde la ventaja de gobernanza | — |
| 5. Compartido entre contextos de una página | Sí, con aislamiento lógico | Contexto | Una sola descarga | Contaminación si el runtime tiene singletons | 1 |
| 6. Varios runtimes especializados en una app | Posible pero desaconsejado: duplica el core | Instancia | Varias descargas | Versiones distintas y globals en el mismo realm | Solo si hay versiones incompatibles |
| 7. DOM y Canvas bajo un mismo runtime | Probable; lo difícil es el foco y la accesibilidad | Región | Una sola descarga | Árbol de accesibilidad incoherente | 2 |

Recomendación: una sola instancia con el core y módulos de capacidad cargados según el manifiesto (nivel 5 con perfiles), mejor que varias instancias (nivel 6).

### Comparación con otros modelos de composición

| Enfoque | Qué se federa | ¿Código de cada equipo en el realm? | Gestión de versiones | Diferencia con Aegis |
| --- | --- | --- | --- | --- |
| Microfrontends | Apps completas (código) | Sí | Por app, con dependencias duplicadas | Aegis federa datos, no código |
| Module Federation | Módulos JS en ejecución, con dependencias compartidas negociadas por semver | Sí | Negociación semver de módulos | Aegis negocia capacidades, no módulos |
| Islands (Astro) | Islas hidratadas dentro de HTML estático | Sí, por isla | Por build | Aegis no hidrata código de la app |
| Server-Driven UI | Respuestas de API que componen componentes nativos ya compilados | Sí (la app cliente) | Componentes desconocidos con fallback | El más parecido; Aegis añade estructura cacheable y un runtime web agnóstico |
| Aegis Federation | Runtime, manifiestos y atlas | No | Capacidades + semver de protocolo y runtime | — |

### Runtime Deployment Graph

El compilador podría generar un grafo de despliegue:

- **Nodos:** builds del runtime (perfil, versión, hash) y fronteras (origen, iframe).
- **Aristas:** qué contextos cargan qué build.
- **Entradas:** capacidades requeridas por cada manifiesto, dominio de confianza, binding de gateway y presupuesto de bytes.
- **Restricciones duras:** nunca compartir instancia entre dominios de confianza y solo combinar versiones compatibles.
- **Objetivo:** minimizar los bytes por recorrido de usuario y el número de artefactos que hay que auditar.

Es un problema de partición de chunks con restricciones de seguridad. Es viable, pero sería complejidad prematura en v0.x. Decisión: no se implementa antes de F3. F0 y F1 solo garantizan que los manifiestos declaran la información que el grafo necesitará.

### Riesgos de la federación

- **Concentración de vulnerabilidades:** un fallo del runtime afecta a todas las apps. Mitigación: core mínimo, fuzzing del parser, SRI, despliegue escalonado por origen (nivel 3) y revocación de versiones.
- **Incompatibilidad entre versiones:** semver separado para protocolo, runtime y manifiesto, matriz de compatibilidad en CI y degradación declarada.
- **Dependencia de un proveedor central:** especificación abierta, conformidad independiente del lenguaje y runtime autoalojado por defecto. Servirlo desde un CDN de terceros no aporta caché entre sitios y añade un eslabón a la cadena de suministro.
- **Particionamiento de caché:** Chrome usa como clave el sitio de nivel superior y el del marco, y Safari el eTLD+1 de nivel superior ([fuente](https://developer.chrome.com/blog/http-cache-partitioning?authuser=2)). La única excepción de Chrome es una lista curada a mano de recursos de terceros muy extendidos ([fuente](https://groups.google.com/a/chromium.org/g/blink-dev/c/oKoNHxyhZxs)), y no es una vía realista para Aegis.

### Restricciones que se fijan desde la Fase 0

No bloquean la federación y apenas cuestan en el spike:

1. Ningún singleton global en el runtime. Todo el estado vive en objetos de contexto, con una API explícita: `createRuntime()`, `mount(context)`, `unmount()`, `dispose()`.
2. Todo mensaje VSA lleva `viewId` y el runtime lo enruta por contexto. Los `zoneId` son únicos dentro de su vista.
3. El binding de gateway es configuración del contexto, nunca una constante global.
4. Los tokens viven en el contexto que los recibió y solo viajan en sus peticiones.
5. El manifiesto declara `requires` y `optional` como capacidades versionadas; el runtime expone `provides`.
6. Semver separado para protocolo, runtime y manifiesto.
7. El renderer se conecta por una interfaz definida, por contexto o por región. El core no conoce campos de ningún renderer.
8. El build del runtime no puede depender de ninguna entrada de la app: un test comprueba que el hash no cambia al cambiar de app.
9. El manifiesto reserva campos para el dominio de confianza y la clasificación de datos (pueden ir vacíos en v0.x).
10. Queda documentado que un contexto no es una frontera de seguridad.

## Unidad de despliegue y ASEF

La aportación con más valor empresarial puede no ser eliminar el DOM, sino **cambiar la unidad de despliegue del frontend**: pasar de código ejecutable por aplicación a artefactos declarativos (manifiesto, atlas y datos) sobre un runtime común, auditado y versionado.

| Cambio | ¿Hay que tocar el runtime? |
| --- | --- |
| Cambiar el diseño de un formulario | No, si bastan las capacidades existentes |
| Añadir un campo | No necesariamente |
| Modificar una regla de negocio | No (vive en el servidor) |
| Crear un dashboard | No, si usa componentes compatibles |
| Crear una aplicación nueva | No necesariamente |
| Añadir una capacidad gráfica nueva | Posiblemente |
| Incorporar un renderer nuevo | Sí, en su módulo |
| Corregir una vulnerabilidad del motor | Sí |

Matices que se mantienen:

- **En web, desplegar frontend ya es barato** (subir a la CDN). La ventaja no es la velocidad de despliegue, como ocurre con la Server-Driven UI móvil frente a las tiendas de apps, sino la gobernanza: un cambio declarativo se valida con esquema y reglas, mientras que un cambio de código exige revisión de código.
- **Declarativo no significa inocuo.** Un cambio de manifiesto puede reasignar una zona o una etiqueta y engañar al usuario; por ejemplo, rotular como "Cancelar" una zona que dispara `transfer.authorize`. Mitigación: manifiestos firmados en el pipeline, revisión obligatoria de cambios en el contrato de eventos y H-VISUAL-CONSISTENCY.
- **El equipo del runtime puede convertirse en cuello de botella** cuando falta una capacidad. Mitigación: un proceso de extensiones y perfiles con plazos definidos.
- **"Runtime certificado" solo se usará si existe un proceso de certificación real.** Mientras tanto: runtime auditado y versionado.

### ASEF — Application-Specific Executable Footprint

ASEF mide cuántos bytes de código ejecutable (JS, WASM) específico de una aplicación descarga el navegador en un recorrido de usuario. Para una app *a* de una cartera *P* y un recorrido *j*, se suman los recursos ejecutables cargados cuyo hash no comparte ninguna otra app de la cartera:

```latex
ASEF(a, j) = \sum_{r \in X(a,j),\; h(r) \notin H(P \setminus \{a\})} \mathrm{size}(r)
```

Se reporta junto al **Inventario Ejecutable de la Cartera (IEC)**: el número de artefactos ejecutables distintos y sus bytes totales en *P*.

Reglas de medición:

- Se mide el hash **tal como se despliega**. Si React va empaquetado dentro del bundle de cada app, cuenta como específico. Se desglosa en código de la app, framework y dependencias.
- Se mide sobre los ejemplos reales de React y Astro, no sobre supuestos.
- **ASEF es casi cero también en HTML sin JS y en HTMX.** Por tanto, solo diferencia a Aegis frente a SPA e islas, y debe reportarse junto a la interacción que se consigue (feedback local, actualizaciones parciales, estados sin recargar).
- Una simulación de inventario (por ejemplo, 100 apps × 150 KiB frente a 3 perfiles × 15 KiB) ilustra el orden de magnitud del inventario. No es un ahorro de tráfico ni una reducción proporcional de vulnerabilidades: también hay que auditar manifiestos, compilador, contratos, servicios e infraestructura.

## Seguridad

La seguridad de negocio vive en el gateway y es igual para todas las implementaciones. Lo específico de Aegis es convertir algunas propiedades del cliente en **restricciones arquitectónicas comprobadas en el build**, en lugar de depender de la disciplina de cada equipo.

### Clasificación de riesgos

| Categoría | Clasificación | Mecanismo en Aegis | ¿La consigue una baseline con configuración? | Verificación en build |
| --- | --- | --- | --- | --- |
| Código específico de la app expuesto | Eliminado (si se cumple H-RUNTIME-SHARING) | Runtime agnóstico de la app | HTML sin JS o HTMX con `allowEval=false`: sí. React o Astro con islas: no | Hash del runtime idéntico entre apps |
| Lógica de presentación expuesta | Trasladado: de código a datos del manifiesto | Manifiesto declarativo | — | Inventario del manifiesto |
| Dependencias JS en ejecución | Eliminado | Runtime sin dependencias | Vanilla: sí. React o Astro: no | SBOM del runtime con 0 entradas |
| Superficie de ejecución de terceros | Reducido | CSP con un único hash de script | Sí con una CSP estricta, poco habitual en la práctica | CSP generada en el build; el test falla si aparece otro script |
| DOM-based XSS | Eliminado en el runtime | Solo `textContent` y `fillText`; `require-trusted-types-for 'script'` con `trusted-types 'none'` | Sí con Trusted Types; React escapa por defecto salvo `dangerouslySetInnerHTML` | CSP de Trusted Types + análisis estático de sumideros |
| HTML injection | Eliminado: el protocolo no transporta HTML | Overlays siempre como texto | HTMX no, por diseño (intercambia HTML) | Validador del protocolo |
| DOM clobbering | Reducido | El runtime no lee globals ni elementos por nombre; DOM mínimo | Sí, con disciplina | Lint del runtime |
| Manipulación estructural de la UI | Reducido solo en L1 (Aegis Visual) | Sin DOM de negocio | Sin equivalente | H-TAMPER |
| Exposición de contratos internos | Reducido | Contrato público mínimo (eventos e inputs); el privado solo en servidor | Sí, con disciplina | H-EXPOSURE |
| Descubrimiento de rutas de negocio | Reducido: un único endpoint, aunque los eventos se pueden enumerar desde el manifiesto | `POST /_aegis/event` | Similar con RPC o GraphQL | Escaneo de URLs internas en la salida |
| Persistencia sensible | Eliminado en el runtime | Ninguna API de almacenamiento | Sí, con disciplina | Análisis estático |
| Cadena de suministro frontend | Reducido y concentrado | Un único artefacto auditado | No en ecosistemas npm típicos | SBOM, SRI y build reproducible |
| Comportamiento ejecutable en datos dinámicos | Eliminado por gramática cerrada | El validador rechaza campos y tipos desconocidos y URLs `javascript:` | HTMX permite `hx-on` con eval salvo que se desactive ([fuente](https://akhilsharma90.github.io/Akhil-Tutorials-Website/docs/htmx/htmx/security_in_htmx)) | Fuzzing + fixtures inválidos |

**Sin cambio (convencionales):** autorización, CSRF, replay, doble gasto, gestión de sesión y rate limiting.

**Introducidos por Aegis:**

- Concentración: un fallo del runtime compartido afecta a todas las apps (ver *Federación del runtime*).
- El parser de VSA es una superficie de ataque nueva.
- Desincronización entre la capa pintada y el input nativo. Mitigación: confirmación con el valor que devuelve el servidor.
- Zonas que no coinciden con lo pintado (clickjacking interno). Mitigación: H-VISUAL-CONSISTENCY.
- Accesibilidad del renderer Canvas, con obligaciones legales en banca de la UE.
- El manifiesto actúa como mapa público del contrato de eventos.

Trusted Types ya es Baseline en los navegadores actuales desde febrero de 2026 ([fuente](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Content-Security-Policy/require-trusted-types-for)), lo que permite que el navegador haga cumplir la ausencia de sumideros DOM peligrosos.

### viewToken

Es un token de versión de vista, no una capa de autenticación. Vincula `viewId`, `buildId`, `stateVersion`, el hash de la sesión, `iat`, `exp` y `kid`, con firma HMAC-SHA256. Sirve para detectar vistas obsoletas, builds incompatibles y conflictos de estado. La identidad viene de la cookie de sesión y la autorización del servicio de negocio. Con varios contextos, cada uno guarda y envía solo su propio token.

## Benchmark

El formulario es el benchmark fundacional, pero no basta para juzgar la arquitectura. Se fijan cuatro escenarios **cerrados**: son la lista completa de casos que pueden justificar un GO. No se añaden escenarios después de medir.

| Escenario | Qué representa | Hipótesis principales | Líneas base | Fase |
| --- | --- | --- | --- | --- |
| A — Secure Transfer | 2 campos, 1 operación financiera, estados discretos | H-PROTO, H-DELTA, H-SEC-EQ, H-CANVAS-A11Y | Vanilla, HTMX, Aegis DOM, Aegis Visual | 0 |
| D-mini — Reutilización | Segunda app distinta (panel de 30 dispositivos con estado y una acción) con el mismo runtime | H-RUNTIME-SHARING, H-AMORTIZATION | Aegis DOM y Aegis Visual (bytes comparados en F1) | 0 |
| B — Enterprise Dashboard | 20 a 100 componentes, actualizaciones parciales, estados reutilizables | H-AMORTIZATION, H-COMPILE | Vanilla, HTMX, React optimizado, Aegis DOM y Visual | 1 |
| C — Operational Control Panel | Inventario, conectividad, alertas, selección, cambios discretos frecuentes, acciones autorizadas | H-AMORTIZATION, H-TAMPER, H-COMPOSITION | Igual que B | 1–2 |
| D — Reutilización completa | Dos o más apps con runtime idéntico y atlas y manifiestos independientes | H-RUNTIME-SHARING, H-GOVERNANCE, H-FEDERATION | Microfrontends con React y app por app | 2–3 |

### Reglas de imparcialidad

- Las líneas base son funcionalmente equivalentes y están optimizadas para producción: HTMX con respuestas mínimas, React con memoización y code-splitting, Vanilla con actualizaciones finas.
- Mismo gateway, mismo servicio de negocio, misma CSP base y mismas condiciones de red.
- Toda comparación de bytes se reporta como curva (H-AMORTIZATION), en frío y en caliente, no como un único número.
- Se publican los resultados desfavorables con la misma prominencia que los favorables.

Si una baseline tiene un fallo de seguridad de implementación (por ejemplo, un token en localStorage o una página SSR que devuelve datos sin sesión), se corrige antes de comparar y se reporta aparte. No cuenta como ventaja de Aegis: es un defecto de esa implementación, no de su arquitectura. Las mediciones finales se hacen en local sin red (n ≥ 5, mediana y p95) y, como segunda serie, con red 4G y CPU ralentizadas; las URLs públicas quedan para la demo.

### Métricas de la Fase 0

- Bytes transferidos y decodificados por recurso, separando payload de aplicación y overhead HTTP.
- Peticiones por escenario: frío, caliente, sesión típica (carga, 5 hovers, 2 campos, 1 transferencia válida, 1 inválida, 1 duplicada) y sesión intensiva (20 actualizaciones).
- FCP estándar y First Visual Projection propia, siempre reportadas juntas.
- Latencia de procesamiento de interacción e INP en Chromium.
- Test de conformidad IDLE.
- Hash del runtime en cada app y bytes de JS específico por app.
- Checklist manual de accesibilidad por perfil.

Las pruebas de carga, el modelo económico y Playwright en tres navegadores pasan a F2 y F3.

## Plan por fases

Cuatro fases de 14 a 16 semanas en total. Cada fase es una sesión de agente independiente con su propio prompt. Los gates deciden **por activo**: un resultado negativo invalida el componente afectado, no el proyecto.

&#91;embedded content: hoja de ruta · 4 fases, 3 gates\]

### Decisiones por activo

Cada fila se fija antes de medir. "Si se refuta" dice qué cae y qué sigue vivo.

| Activo | Hipótesis que lo sostienen | Si se refuta | Lo que sigue viable |
| --- | --- | --- | --- |
| Protocolo VSA | H-PROTO, H-DELTA-REL, H-MULTICLIENT | Se rediseña el core; si aún así exige ramas por renderer, VSA deja de ser agnóstico | Compilador y gateway como framework de un solo renderer |
| Runtime universal y federación | H-RUNTIME-SHARING, H-MULTICONTEXT, H-FEDERATION, H-GOVERNANCE | Runtime por app (nivel 4) | VSA, renderers, compilador |
| Renderer DOM (Aegis DOM) | H-AMORTIZATION en B y C | Se mantiene solo como referencia de medición | Aegis Visual, VSA multicliente |
| Renderer Canvas (Aegis Visual) | H-CANVAS-A11Y por perfil, H-HTML-IN-CANVAS, H-TAMPER L1 | Se limita a los perfiles y casos donde pase (por ejemplo, Pure) | Todo lo demás |
| Estampado de plantillas y atlas | H-AMORTIZATION | Se prueba atlas vectorial en lugar de ráster, o se sustituye por render directo desde el manifiesto | Proyección visual con otra técnica |
| Compilador | H-EXPOSURE, H-VISUAL-CONSISTENCY, H-COMPILE | Manifiestos escritos o generados por herramientas externas | Runtime y protocolo |
| Visual Gateway | H-SEC-EQ, H-SCALE | Se corrige; no es opcional | — |

### NO-GO global, definido de antemano

El proyecto se detiene si, al cerrar la Fase 2, se cumplen las tres condiciones:

1. H-PROTO está refutada, o lo están a la vez H-RUNTIME-SHARING y H-EXPOSURE (no queda ninguna propiedad diferencial verificable).
2. Ningún activo supera su criterio en ninguno de los escenarios A–D.
3. No hay ventaja en ninguna dimensión predeclarada: bytes amortizados, exposición verificable, cadena de suministro o multicliente.

Este límite evita que el proyecto se vuelva infalsable buscando un escenario favorable tras otro.

### Reglas comunes a todas las fases

- El agente empieza leyendo el informe de la fase anterior y el estado del repositorio.
- Cada fase cierra con tests en verde o con fallos documentados, nunca desactivados.
- Los criterios se congelan al empezar la fase. Un criterio que resulte injusto se documenta aparte, sin cambiar el veredicto.

## Alcance

La Fase 0 solo crece en una cosa respecto a v0.2: una segunda mini-app para probar H-RUNTIME-SHARING. Las restricciones de federación se cumplen en el diseño del runtime, pero la federación no se construye.

| Capacidad | F0 (spike) | F1 (v0.2.0) | Más adelante |
| --- | --- | --- | --- |
| VSA core, validadores, fixtures | Sí | Ampliado | — |
| Campos de capacidades (`requires`, `optional`, `provides`) | Declarados y validados | Negociación con fallback | Perfiles en F2 |
| Runtime sin singletons, API de contextos | Sí (restricción de diseño) | H-MULTICONTEXT completo | Federación por niveles en F2–F3 |
| Segunda mini-app con el mismo runtime | Sí | Escenarios B y C | Escenario D completo en F2–F3 |
| Aegis DOM y Aegis Visual | Sí, escritos a mano | Generados por el compilador | Composición DOM + Canvas en F2 |
| HTML-in-Canvas | No | Prototipo exploratorio | — |
| Compilador DSL → IR | No: manifiestos a mano | Sí, con H-EXPOSURE y H-VISUAL-CONSISTENCY | — |
| CSP con hash único y Trusted Types | Sí | Sí | — |
| Gateway seguro + PostgreSQL | Sí | Dos instancias sin sticky sessions | — |
| React, Astro | No | No | F3 |
| k6, Docker, Kubernetes | No | No | F2 |
| Cliente nativo (H-MULTICLIENT) | No | No | F2 |
| Runtime Deployment Graph | No | No | F3 o posterior |
| Modelo económico | No | No | F3 |
| Formatos binarios, WebSocket, WebTransport | No | No | Solo si las mediciones lo justifican |

## Prompt para la Fase 0 (spike)

Las modificaciones justifican una versión revisada: segunda mini-app, restricciones de federación, criterios por activo y niveles de atacante. Sigue siendo un spike de dos semanas.

```markdown
# AEGIS — FASE 0: SPIKE DE VALIDACIÓN v0.2.1 (máx. 2 semanas)

## Objetivo
Obtener evidencia para decidir, ACTIVO POR ACTIVO, si VSA, el runtime
universal y Aegis Visual merecen un compilador. No construyas el
framework. Hipótesis de esta fase: H-PROTO, H-RUNTIME-SHARING,
H-AMORTIZATION (escenarios A y D-mini), H-DELTA-ABS, H-DELTA-REL,
H-CANVAS-A11Y (por perfil), H-TAMPER (L1 y L2), H-SEC-EQ.
Smoke test de H-MULTICONTEXT (sin veredicto).

## Contexto que debes asumir
- Canvas, WASM u ofuscación NO protegen datos frente a quien controla
  el navegador. Resistir la automatización no es seguridad de negocio.
- Un contexto de ejecución es aislamiento lógico, no de seguridad.
- La seguridad de negocio está en el gateway y es igual para todas las
  variantes.
- Un resultado REFUTED es un éxito del spike si está bien medido.

## Paso 0: congelar criterios
Copia la tabla de hipótesis del documento v0.2.1 en
docs/phase0-criteria.md con sus umbrales. No la modifiques después.

## Entregables
1. packages/protocol: tipos + validadores en runtime sin dependencias.
   Mensajes: StaticManifest (con requires / optional / trustDomain /
   dataClass), DynamicState, Delta, EventRequest, EventResponse,
   ErrorResponse. Todo mensaje lleva viewId. Gramática cerrada: campos
   desconocidos rechazados, sin HTML, sin URLs javascript:.
   Fixtures válidos e inválidos en specs/fixtures/.
2. specs/VSA-0001-core.md (borrador): mensajes, capacidades, semver
   separado de protocolo/runtime/manifiesto, duplicados, desorden,
   incompatibilidad.
3. packages/runtime: API createRuntime() / mount(context) / unmount()
   / dispose(). Sin singletons ni globals. Binding de gateway y tokens
   por contexto. Renderers conectados por interfaz:
   a. renderer DOM (solo textContent / createElement)
   b. renderer Canvas (dos capas, rectángulos sucios, input nativo,
      puente semántico)
   El build del runtime NO puede leer ninguna entrada de la app.
4. Gateway Node.js nativo + PostgreSQL: cookie HttpOnly, Origin, CSRF,
   viewToken HMAC, idempotencia en la misma transacción, stateVersion.
   Endpoints equivalentes para HTMX y Vanilla contra el MISMO servicio.
   CSP: script-src con un único hash; require-trusted-types-for
   'script'; trusted-types 'none'.
5. App A "Transferencia Segura" en 4 clientes: Vanilla, HTMX,
   Aegis DOM, Aegis Visual.
6. App D-mini "Panel de dispositivos" (30 dispositivos, estado,
   selección, 1 acción autorizada) en Aegis DOM y Aegis Visual, con
   EXACTAMENTE el mismo archivo de runtime que la app A.
7. Tests:
   - hash SHA-256 del runtime idéntico en A y D-mini; 0 bytes de JS
     específico por app;
   - el hash del runtime no cambia al recompilar con otra app;
   - smoke: A y D-mini montadas en la misma página como dos contextos;
     eventos de uno no cambian el estado del otro y cada petición lleva
     solo su token;
   - matriz de seguridad con peticiones directas, sin runtime;
   - conformidad IDLE.
8. Medición con Playwright (solo Chromium): escenarios frío, caliente,
   sesión típica y sesión intensiva. Curva de bytes por número de
   actualizaciones (H-AMORTIZATION) y mensaje completo en wire
   (H-DELTA-REL). Salida: benchmarks/results/phase0.json y .csv.
9. H-TAMPER: script L1 (selectores genéricos) y script L2 (adaptador
   que conoce Aegis) contra las 4 variantes. Documenta dónde desaparece
   la ventaja.
10. docs/phase0-a11y.md: checklist por perfil (Accessible y Pure). Lo
    que requiera una persona con lector de pantalla queda NOT TESTED.
11. docs/phase0-report.md: por hipótesis, H1, criterio congelado,
    resultado, entorno, limitaciones y veredicto (VERIFIED / PARTIALLY
    VERIFIED / NOT VERIFIED / REFUTED). Después, la decisión por
    activo según la tabla "Decisiones por activo" y si se acerca alguna
    condición del NO-GO global.

## Fuera de esta fase
Compilador, escenarios B, C y D completos, HTML-in-Canvas, perfiles de
capacidades, niveles de federación, composición DOM + Canvas, cliente
nativo, React, Astro, k6, Docker, Kubernetes, modelo económico.

## Reglas
- Dinero en enteros (céntimos). Nunca floats.
- Overlays siempre como texto (textContent / fillText).
- Nada sensible en localStorage, sessionStorage ni IndexedDB.
- Sin requestAnimationFrame permanente.
- Mide; no estimes. Lo no medido es NOT MEASURED.
- No cambies criterios después de medir. No desactives tests que fallan.

## Comandos
npm install · npm run db:up · npm run build · npm start · npm test
· npm run bench:phase0
```

## Riesgos y decisiones abiertas

| Riesgo o decisión | Impacto | Propuesta |
| --- | --- | --- |
| Tensión entre H-RUNTIME-SHARING y H-TAMPER (monocultivo) | Medio: un adaptador de atacante sirve para todas las apps | Asumirlo y documentarlo; la ventaja L1 no se usa como argumento de seguridad |
| Concentración de vulnerabilidades en el runtime compartido | Alto | Core mínimo, fuzzing del parser, SRI, despliegue escalonado por origen, revocación de versiones |
| Proyecto infalsable a base de buscar escenarios favorables | Alto | Escenarios A–D cerrados y NO-GO global fijado de antemano |
| Aegis Visual no cumple Accessible | Alto para consumidor; bajo para el resto | Evaluar por perfil; investigar HTML-in-Canvas, que aún es experimental |
| El layout del build no coincide con las fuentes del cliente | Medio | Fuente propia con hash y coste medido |
| Aegis DOM no amortiza frente a HTMX en ningún escenario | Alto para el argumento de bytes | El valor de VSA se apoya entonces en exposición verificable, cadena de suministro y multicliente |
| La federación hace crecer el alcance | Medio | Solo restricciones de diseño en F0; la federación se evalúa en F1–F3 |
| Dependencia de un proveedor central | Medio | Especificación abierta y runtime autoalojado por defecto |
| El agente sobrepromete resultados | Alto | Una fase por sesión, criterios congelados, NOT MEASURED |
| Licencia del protocolo | Por decidir | Propuesta: especificación CC-BY 4.0, código Apache-2.0 |
| Plataforma del segundo cliente (iOS, Android o TV) | Por decidir | Elegir en el Gate 1 |
| Quién hace el checklist manual de accesibilidad | Por decidir | Requiere una persona con lector de pantalla real; no se puede delegar al agente |

## Fuentes

- [Phoenix LiveView 1.0: partes estáticas y dinámicas](https://phoenixframework.org/blog/phoenix-liveview-1.0-released)
- [Blazor: estado del circuito y afinidad de sesión](https://learn.microsoft.com/en-nz/aspnet/core/blazor/fundamentals/signalr?view=aspnetcore-9.0)
- [Adaptive Cards: principios (sin código de autor)](https://learn.microsoft.com/en-us/adaptive-cards/resources/principles)
- [Shopify Remote DOM](https://github.com/Shopify/remote-dom)
- [Airbnb Ghost Platform (SDUI)](https://medium.com/airbnb-engineering/a-deep-dive-into-airbnbs-server-driven-ui-system-842244c5f5)
- [React Server Components y componentes cliente](https://www.debugbear.com/blog/react-server-components)
- [Rive: entradas de máquinas de estado](https://rive.app/docs/runtimes/web/inputs.md)
- [Flutter: retirada del renderer HTML y tamaño de CanvasKit](https://groups.google.com/g/flutter-announce/c/JqkMe7cPkQo)
- [Flutter: accesibilidad web](https://docs.flutter.dev/ui/accessibility/web-accessibility)
- [HTML-in-Canvas: conceptos](https://developer.chrome.com/docs/web-platform/html-in-canvas/concepts?hl=en)
- [Revisión inicial del W3C TAG sobre HTML-in-Canvas](https://lists.w3.org/Archives/Public/public-webapps-github/2026Aug/0154.html)
- [Particionamiento de la caché HTTP en Chrome](https://developer.chrome.com/blog/http-cache-partitioning?authuser=2)
- [Chrome: caché compartida para recursos muy extendidos](https://groups.google.com/a/chromium.org/g/blink-dev/c/oKoNHxyhZxs)
- [MDN: require-trusted-types-for](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Content-Security-Policy/require-trusted-types-for)
- [Seguridad en HTMX: allowEval y hx-on](https://akhilsharma90.github.io/Akhil-Tutorials-Website/docs/htmx/htmx/security_in_htmx)

Las caracterizaciones de Module Federation, microfrontends e Islands proceden de conocimiento general y no se han verificado con fuentes en esta revisión.

# Por qué el navegador no debería calcular ni decidir nada

*Borrador para que lo publique el propietario. Cada cifra sale de [`docs/claims.md`](../claims.md)
con sus condiciones.*

Llevamos quince años moviendo trabajo al navegador. Una pantalla de negocio típica descarga hoy un
bundle, pide los datos a una API y después calcula en el navegador: suma los totales, formatea el
dinero y las fechas, decide qué botones están activos, valida el formulario, ordena y pagina la
tabla. El servidor vuelve a hacerlo todo, porque no puede fiarse del navegador. Dos
implementaciones de las mismas reglas, en dos lenguajes, sincronizadas a mano.

Luxel parte de la regla contraria: **el navegador no calcula nada y no decide nada.** Este artículo
explica qué significa, por qué lo elegimos, qué no es y cuánto cuesta.

## Qué hace Luxel

**Compile once. Project information. Not application code.** (Compila una vez. Proyecta información.
No código de aplicación.)

Luxel es un framework para CWP (Compiled Web Projection, proyección web compilada). CWP es el nombre
que damos al modelo que implementa Luxel, una categoría propia junto a SPA y SSR: la interfaz se
compila una sola vez en una plantilla pública; en cada petición el servidor rellena solo valores; el
navegador ejecuta un único runtime universal y no recibe código de la aplicación. SSR con
hidratación (como lo distribuyen los frameworks al estilo de React) también renderiza en el servidor,
pero después envía el código de la aplicación al navegador para hidratarla. CWP no envía ninguno y no
hidrata. El nombre es nuestro, no un estándar de la industria; lo define el
[README](../../README.md#what-cwp-is).

Luxel proyecta información compilada.

1. Escribes una vista en TSX. En el build se **compila una sola vez** en una plantilla pública (HTML
   con huecos numerados), un mapa de huecos y un manifiesto con las zonas y los eventos de la vista.
   Nada de eso contiene datos de usuario, así que todo puede ir a una caché pública.
2. En cada petición, **el servidor rellena los huecos** con texto escapado. No ejecuta componentes ni
   renderiza nada por usuario: solo escribe valores en los huecos. El servidor es la única
   autoridad: lee los datos, calcula cada total, formatea cada fecha e importe, aplica cada regla y
   decide qué puede hacer el usuario.
3. En el navegador, **un runtime universal reanuda** la página que ya está pintada. No hidrata: al
   montarse no crea, borra ni reescribe ningún nodo de la página del servidor. Cuando el usuario
   actúa, envía el evento; cuando el servidor responde, escribe los valores nuevos en los huecos que
   cambiaron. Eso es todo lo que hace.

El runtime es el mismo conjunto de ficheros para todas las aplicaciones, cada uno con el mismo hash.
Tu aplicación envía **cero bytes de código ejecutable propio** al navegador. Lo llamamos ASEF = 0
(huella ejecutable específica de la aplicación), y el build lo comprueba.

## Por qué: tres razones

**Coherencia.** Una regla escrita una vez no puede divergir. Si el total, el número de páginas, la
escala del gráfico y el mensaje "no puedes transferir más que tu saldo" vienen todos del servidor, el
navegador no puede mostrar una cifra que el servidor no aceptaría. No hay una segunda implementación
que olvidar cuando cambia una regla, ni un "en el cliente funcionaba pero la API lo rechazó".

**Simplicidad.** Nada que hidratar, ningún estado de cliente que sincronizar con el servidor,
ninguna caché de datos del servidor en el navegador que invalidar. Una página es una plantilla más
unos valores; una actualización es una lista de huecos y su texto nuevo. Cuando algo falla, falla en
un solo sitio.

**ASEF = 0.** Como el navegador no decide nada, no necesita código de la aplicación. Todas las
aplicaciones envían los mismos módulos de runtime auditados, la Content-Security-Policy de la página
enumera exactamente sus hashes y se exigen Trusted Types. No hay un bundle por aplicación que
revisar, que actualizar o en el que se cuele un secreto.

## Qué no es: una medida de seguridad

Sería fácil vender "sin código en el navegador" como seguridad. No lo es, y no lo afirmamos. Quien
controla el navegador puede leer todo lo que la página muestra y enviar todas las peticiones que la
página puede enviar; un adaptador que conoce Luxel hace exactamente eso (nuestro propio estudio de
manipulación, H-TAMPER L2). Las plantillas compiladas, los tokens de vista y la ausencia de código de
la aplicación encarecen, como mucho, los scripts genéricos.

**La seguridad es la autoridad del servidor**: la cookie de sesión (HttpOnly, Secure, SameSite), las
comprobaciones exactas de Origin y CSRF, los tokens de vista firmados con HMAC-SHA256, la
idempotencia en la misma transacción que el efecto, el control de versión del estado y la
autorización de cada rol × evento × recurso. Nuestra matriz de ataques se envía *sin* el runtime,
directamente al servidor, y se rechaza sin ningún efecto (afirmación 8). La regla "el navegador no
decide nada" hace esa autoridad más fácil de ver; no la sustituye.

## Cuánto cuesta

La regla tiene un precio, y lo medimos.

- **Cada recálculo es un viaje de ida y vuelta.** Cambiar un campo que afecta a un total, pasar de
  página, buscar: todo va al servidor. En nuestro perfil 4G son unos 165 ms (Sprint 7). Las
  aplicaciones que deben recalcular a cada tecla, funcionar sin conexión o dibujar en local (editores,
  mapas, juegos, hojas de cálculo) no son para Luxel.
- **Las lecturas llevan su contexto de seguridad.** Una búsqueda en una tabla de movimientos cuesta un
  7 % más de bytes que el GET de una SPA de React; una ordenación detrás de HTTP/2 cuesta 1,03 ×
  (1 294 frente a 1 256 B). Las publicamos como pérdidas.
- **Todavía no hay push.** Los datos que cambian en el servidor se consultan periódicamente.
- **Un conjunto cerrado de componentes.** Los autores no escriben JavaScript de cliente, así que un
  widget que Luxel no tiene es una carencia (las listamos en `GAPS.md`), no un `npm install`.

## Qué medimos

Todos los tiempos se midieron en una máquina de medición, con cargas en frío sobre un perfil de red
4G y la CPU ralentizada ×4. Nunca se comparan cifras de máquinas distintas. Los tiempos y los totales
de JavaScript se midieron antes del cambio del 2026-12-03 en el módulo núcleo del runtime
(+61 B sin comprimir, +5 B en Brotli); no se han vuelto a medir (`docs/claims.md`, regla 7 de los criterios). Cada
cifra de CPU es el coste de una vista de página en frío con un solo usuario: no cubre ninguna
interacción, y no se ha medido nada con usuarios concurrentes.

- **Interactividad tras una carga en frío:** 276 frente a 864 ms contra Astro (Sprint 8); 0,42 × y
  0,46 × el control de Astro en dos pantallas con muchos datos. Astro hidrata; Luxel reanuda.
- **Tal como se distribuye cada framework** (la misma aplicación en una SPA de React, Astro,
  JavaScript sin framework y HTMX): la primera pintura de Luxel es 0,17–0,58 × la suya, su
  interactividad empata con la de vanilla (0,963 ×) y queda muy por delante de Astro y la SPA, y envía
  los 10 elementos de una lista de seguridad común (7 cabeceras y 3 atributos de cookie) donde las
  demás envían 7–8 (Sprints 10–11).
- **En la red:** una actualización en caliente cuesta 1 173,8 B frente a los 1 176,9 B de las líneas
  base JSON en HTTP/1.1; detrás de HTTP/2 cuesta 1,07 × (361 frente a 337 B).
- **Una aplicación de negocio real (piloto interno)** reconstruida con Luxel y comparada con su
  versión en Next.js 16, mismo backend, base de datos y datos de prueba, en las 9 pantallas de datos
  que tienen ambas: interactiva en 0,29–0,35 × el tiempo, primera pintura en 0,22–0,26 ×, 0,06–0,07 ×
  el JavaScript y 0,03–0,10 × la CPU de frontend por vista (Sprint 11; un usuario, una vista de página
  en frío cada vez).
- **El núcleo del runtime** ocupa 8 113 B en Brotli (8 106 B antes del botón de cierre de sesión y del cambio de
  ámbito npm del 2026-12-03).
- **Métricas de pintura del navegador** (Sprint 12, la primera pintura con contenido y la mayor pintura
  con contenido que mide Chromium, 20 ejecuciones por objetivo): en el laboratorio la primera pintura de
  Luxel empata con la alternativa más rápida configurada igual (264 frente a 260 ms); en las 9 pantallas
  de datos del piloto interno su mayor pintura llega en 0,27–0,32 × el tiempo de la versión en Next.js 16,
  y en 0,70 × en el login.
- **Tareas, y el coste de una vista de página** en el piloto interno: entrar hasta la primera pantalla
  tarda 0,71 × el tiempo y una búsqueda 0,48 ×; una vista de página en frío con un solo usuario cuesta el
  5–19 % de la CPU del lado del servidor (frontend, backend y base de datos juntos) en las pantallas de
  datos y el 78 % en el login. Esa cifra no cubre las interacciones ni muchos usuarios a la vez: no se ha
  hecho ninguna prueba de carga con usuarios concurrentes. En el laboratorio una transferencia
  empata con la alternativa más rápida y una búsqueda tarda 1,12 × lo que JavaScript sin framework con su
  CSS en línea.
- **Frente a una aplicación Next.js 16 optimizada a mano** (Server Components, sin peticiones desde el
  cliente, CSS en línea), en tres pantallas del piloto: 0,07–0,08 × el JavaScript, las dos tareas en
  0,76–0,78 × el tiempo y 0,16–0,50 × la CPU de servidor por vista (de nuevo, una vista de página en frío
  con un solo usuario). Su mayor pintura con contenido empata en las
  dos pantallas de datos desde el Sprint 12.1 (336 frente a 340 ms y 292 frente a 300 ms: un empate dentro
  de ±3 %, no una victoria; afirmación 43). En el Sprint 12, con un límite de CSS en línea de 4 096 B, la
  aplicación Next.js pintó antes las dos (348 frente a 516 ms y 304 frente a 436 ms): esas páginas de Luxel
  enlazaban una hoja de estilos que el navegador espera.

También publicamos lo que perdimos o retiramos: "Luxel pinta primero" no es una afirmación (con el
mismo tratamiento del CSS, una línea base pintó antes o empató), frente a una aplicación Next.js optimizada a mano la pintura en dos
pantallas del piloto es un empate, no una victoria (y era una derrota antes del límite de CSS en línea del
Sprint 12.1), "respuestas de menos de 50 bytes" quedó refutada y el perfil accesible de Canvas
se refutó y está en pausa.

## Dónde está

Luxel 0.1.0-beta.1 es una **beta**. Tiene una especificación (VSA 0.9) en la que cada MUST
tiene un fixture o un test, doce millones de entradas de fuzzing diferencial sin ninguna
discrepancia, el 96 % de los mutantes de los módulos críticos eliminados y un ejercicio corto de red
team que no encontró nada alto ni crítico. **No tiene revisión de seguridad externa** y no lo han
probado desarrolladores ajenos al proyecto. No está "listo para producción" y no afirma conformidad
con WCAG ni OWASP.

Si construyes aplicaciones de negocio (formularios, tablas, cuadros de mando, back offices) y las
reglas ya viven en tu servidor, pruébalo:

```sh
npm create luxel@beta mi-app
```

Cuéntanos dónde no encaja el modelo: para eso está `GAPS.md`. Y si encuentras la forma de que el
servidor haga algo que no debe, infórmanos en privado (`SECURITY.md`).

# Primeros pasos

Esta página te lleva de cero a una app de Luxel en marcha y luego por un cambio de cada tipo: una
vista, una ruta de estado y un evento validado en el servidor. Al final compilas, pruebas y ejecutas
la app como se ejecuta en producción.

Necesitas Node.js 22.12 o posterior.

## 1. Crea la app

Usa npm para crear una aplicación con la versión actual de Luxel, `0.2.0`.

```sh
npm create luxel@0.2.0 my-app
```

Los paquetes del framework se instalan desde el registro de npm en el paso 3.

`create-luxel` rechaza un directorio de destino que existe y no está vacío. `--name` fija el nombre
del paquete (por defecto sale del nombre del directorio).

## 2. O bien: créala desde una copia del código fuente

Sáltate este paso si usaste `npm create luxel@0.2.0`. Cuando trabajas desde una copia del repositorio
de Luxel (para probar un cambio del framework, por ejemplo), empaquetas sus paquetes en tarballs y la
app nueva los instala desde ahí. Nada de Luxel se descarga del registro.

```sh
cd <ruta-a-luxel>
npm install
npm run build          # los tarballs llevan el dist/ compilado
npm run pack:local     # escribe .packs/luxel-framework-*.tgz y .packs/create-luxel-<versión>.tgz
```

`npm run build` también compila el laboratorio de comparación de `examples/`, que tiene sus propias
dependencias (`npm --prefix examples install`). Para compilar solo el framework, ejecuta los dos
primeros pasos de ese script: `npx tsc -b && npm run bundle -w @luxel-framework/runtime`.

Después crea la app con el `create-luxel` de la copia:

```sh
node packages/create-luxel/bin.mjs ../my-app --packages "$PWD/.packs"
```

O, desde cualquier sitio, con el `create-luxel` empaquetado:

```sh
npx --yes --package=<ruta-a-luxel>/.packs/create-luxel-<versión>.tgz create-luxel my-app --packages <ruta-a-luxel>/.packs
```

## 3. Instala y ejecuta

```sh
cd my-app         # ../my-app si la creaste desde una copia del código
npm install
npm run dev
```

Abre http://localhost:4321. Llegas a la página de inicio de sesión. Entra como `demo` con la
contraseña `demo-password`. Este usuario solo existe en desarrollo: no hay ninguno cuando
`LUXEL_ENV=production`.

Ahora tienes:

- una **página de inicio de sesión estática**: la misma página para todos, servida sin sesión;
- una **página de contactos**: un formulario validado en el servidor, una tabla paginada en el
  servidor, una acción de eliminar por fila y un botón para cerrar sesión.

El proyecto tiene esta forma:

```text
luxel.config.ts                  idioma, estilos, variantes, políticas
src/screens/login.screen.tsx     la pantalla de inicio de sesión, en /sign-in (estática, pública)
src/screens/contacts.screen.tsx  la pantalla de contactos, en / (con sesión)
server/bindings.mjs              sesiones, almacén de eventos, scopes (autorización por objeto)
server/contacts.mjs              los datos de demostración (en memoria)
server/users.mjs                 el almacén de usuarios de demostración
src/styles.css                   tu hoja de estilos
tests/app.test.mjs               pruebas de pantalla (sin navegador)
tests/app.spec.mjs               prueba de extremo a extremo (un navegador)
```

Cada pantalla es un archivo, `src/screens/<id de la vista>.screen.tsx`. Declara, una sola vez, qué
muestra la pantalla (su estado), sus mensajes, quién puede cargarla y enviar cada evento, los
handlers, la vista y su dirección. La compilación genera el contrato del servidor a partir de él
([Screens](screens.md)).

Las dos pantallas declaran una ruta limpia en su `route`: la de contactos es `/` y la de inicio de
sesión es `/sign-in`. Una pantalla sin ruta se sirve en `/<variante>/<id de la vista>`; la plantilla
tiene una variante, `dom` ([Routes](concepts.md#routes)).

## 4. Edita una vista y mira cómo se recarga

Abre `src/screens/contacts.screen.tsx` y cambia el encabezado en su `view`:

```tsx
<Text id="title" as="h1">My contacts</Text>
```

Guarda. `luxel dev` recompila y recarga la página. Sigues con la sesión iniciada. Un archivo de
pantalla contiene también los handlers de la pantalla, así que guardarlo arranca un proceso nuevo del
host (la única forma de que Node cargue código nuevo del servidor); en desarrollo la sesión se guarda
en un archivo y sobrevive a eso. Los contactos de demostración están en la memoria del proceso y no
sobreviven: añádelos otra vez. Un cambio de CSS recarga el host en el mismo proceso y conserva las
dos cosas.

Ahora comete un error a propósito. Sustituye el encabezado por `<div>Contacts</div>` y guarda. La
página muestra el error del compilador, escapado, con su código:

```text
src/screens/contacts.screen.tsx:… - error LUXEL-E004 (unknown-component): …
```

En las vistas de Luxel no hay elementos HTML: `Stack`, `Row`, `Text` y los demás componentes son
todo el vocabulario. Deshaz el cambio y la página vuelve.

## 5. Muestra un valor nuevo desde el servidor

Una vista muestra estado del servidor. Cada valor se declara en el `state` de la pantalla, lo llenan
sus handlers y se enlaza en la vista con un accesor. Vamos a añadir una línea que diga quién ha
iniciado sesión. Todo está en `src/screens/contacts.screen.tsx`.

**La declaración**: añade un valor `welcome` y su mensaje.

```ts
const s = screen({
  state: {
    rows: collection({ key: 'id', fields: { name: text(), email: text(), added: text() } }),
    pages: collection({ key: 'id', fields: { label: text() } }),
    summary: text(),
    welcome: text(),
  },
  messages: {
    // ...los mensajes que ya existen
    welcome: 'Signed in as {0}.',
  },
});
```

**Los handlers**: todos los handlers de esta pantalla responden con los valores que devuelve
`contactPage`. Añade ahí el nuevo.

```ts
values: {
  // ...rows y pages, sin cambios
  welcome: message.welcome(userId),
  summary: total === 0 ? message.empty() : message.summary(total, String(total), String(page), String(pages)),
} satisfies typeof s.types.complete,
```

**La vista**: enlázalo, debajo del encabezado.

```tsx
<Text bind={state.welcome} as="p" className="summary" />
```

Guarda. La página muestra ahora "Signed in as u-demo.".

Se comprobaron tres cosas por ti:

- `state.welcome` es un accesor, no una cadena: una errata (`state.welcom`) es un error de TypeScript
  en tu editor, y una cadena en ese lugar (`bind="welcome"`) no compila (`LUXEL-E061`).
- `message.welcome(…)` recibe un argumento por cada marcador. Cualquier otra cosa es un error de
  TypeScript, y también lo es un objeto `values` sin `welcome`: `satisfies typeof s.types.complete`
  pide todos los valores del estado.
- El nombre `welcome` nunca llega al navegador. Solo llega el índice del slot.

## 6. Añade un campo validado en el servidor

Vamos a añadir un teléfono opcional a cada contacto. El navegador solo envía lo que se escribió; el
servidor decide si es válido.

**La declaración.** Añade el campo del elemento y el mensaje de rechazo:

```ts
rows: collection({ key: 'id', fields: { name: text(), email: text(), phone: text(), added: text() } }),
```

```ts
phoneInvalid: 'Enter a phone number: 6 to 20 characters in total, digits or spaces, optionally starting with +.',
```

**El evento.** Un evento declara sus entradas, con sus límites. Añade `phone` a las entradas de
`add`, valídalo y guárdalo:

```ts
// De 6 a 20 caracteres en total (el + cuenta): los mismos 20 que el maxLength de la entrada, abajo.
const PHONE = /^(?=.{6,20}$)\+?[0-9 ]+$/;
```

```ts
add: s.event(
  {
    policy: allow(USER),
    inputs: {
      name: input({ maxLength: 60, required: true }),
      email: input({ maxLength: 254, required: true }),
      phone: input({ maxLength: 20 }),
    },
  },
  async ({ name, email, phone }, ctx) => {
    const cleanName = name.trim();
    const cleanEmail = email.trim().toLowerCase();
    const cleanPhone = phone.trim();
    if (cleanName.length < 1 || cleanName.length > 60) return ctx.reject('VALIDATION', ctx.message.nameInvalid());
    if (!EMAIL.test(cleanEmail)) return ctx.reject('VALIDATION', ctx.message.emailInvalid());
    if (cleanPhone !== '' && !PHONE.test(cleanPhone)) return ctx.reject('VALIDATION', ctx.message.phoneInvalid());
    contactOps.add(ctx.session.userId, { name: cleanName, email: cleanEmail, phone: cleanPhone, addedAt: Date.now() });
    const p = contactPage(ctx.message, ctx.session.userId, 1);
    return ctx.update(p.values).success(ctx.message.added(cleanName)).version(p.version);
  },
),
```

En `contactPage`, añade el teléfono a cada fila. Dale un valor aunque esté vacío: cuando un handler
fija una fila, todos los campos de texto de la fila son obligatorios.

```ts
rows: rows.map((c: { id: string; name: string; email: string; phone?: string; addedAt: number }) => ({
  id: c.id, name: c.name, email: c.email, phone: c.phone ?? '', added: DAY.format(c.addedAt),
})),
```

**La vista.** Añade un campo al formulario (nombra la entrada del evento, y su valor viaja con la
acción del formulario), límpialo cuando la acción tenga éxito y añade una columna:

```tsx
<Row as="form" className="form form--inline">
  <Field for={events.add.inputs.name} label="Name" autoComplete="off" />
  <Field for={events.add.inputs.email} label="Email" autoComplete="off" />
  <Field for={events.add.inputs.phone} label="Phone" autoComplete="off" />
  <Action id="add" event={events.add} status="result" busyLabel="Adding…"
          onSuccess={{ clear: [events.add.inputs.name, events.add.inputs.email, events.add.inputs.phone], focus: events.add.inputs.name }}
          className="button">
    Add
  </Action>
</Row>
```

```tsx
<Text id="h-phone" as="th">Phone</Text>
```

```tsx
<Text as="td">{c.phone}</Text>
```

Pon la cabecera después de "Email" y la celda después de `{c.email}`.

**Los datos** (`server/contacts.mjs`): conserva el teléfono.

```js
add(userId, { name, email, phone, addedAt }) {
  const book = bookOf(userId);
  const contact = { id: `c${randomBytes(6).toString('hex')}`, name, email, phone, addedAt };
  // ...sin cambios
},
```

Guarda y escribe `abc` como teléfono. La zona de estado muestra el mensaje del servidor. Un teléfono
válido añade el contacto y limpia los tres campos.

Fíjate en lo que no escribiste: ningún `fetch`, ningún estado de carga, ningún estado de error,
ninguna validación en el cliente, y ningún nombre dos veces: la entrada, el campo y el argumento del
handler son una sola declaración. La etiqueta de espera, el mensaje en la zona de estado y los campos
limpiados se declaran en la vista y los aplica el runtime compartido.

## 7. Compila y comprueba

```sh
npm run build
```

Esto ejecuta `luxel build` (compila cada pantalla; cualquier error detiene la compilación) y
`luxel check` (las políticas de `luxel.config.ts`: presupuesto de JavaScript, límites de las
colecciones, tamaño de las peticiones, eventos y componentes permitidos, exposición de secretos y de
nombres del servidor, clase de datos de las vistas públicas, y ASEF = 0: ningún código de la app en
los archivos publicados). Los dos muestran un código, una ubicación y una sugerencia por problema.

## 8. Ejecuta las pruebas

```sh
npm test
```

Esto compila y ejecuta `luxel test`: las pruebas de pantalla de `tests/app.test.mjs`, sin navegador.
Arrancan el host real sobre la compilación, abren sus páginas, rellenan campos, pulsan acciones y
leen lo que muestra la página: el inicio de sesión, la validación del servidor, añadir, paginar y
eliminar contactos, y cerrar sesión ([Testing screens](testing-screens.md)).

La prueba de extremo a extremo recorre la misma historia en un navegador:


```sh
npx playwright install chromium
npm run test:e2e
```

La prueba arranca `luxel-host` sobre la compilación (ejecuta antes `npm run build`) con una clave
nueva y recorre toda la app: la página de inicio de sesión estática no tiene cookie y se puede
guardar en caché como pública, el servidor rechaza una contraseña incorrecta y un correo inválido,
se añaden y paginan contactos, y cerrar sesión vuelve a la página de inicio de sesión.

## 9. Ejecútala como en producción

Usa `npm run dev` para el desarrollo local. Para el despliegue, `npm run build` compila, comprueba y
prepara la procedencia sin firmar (`luxel sign --prepare`), sin clave de firma. Firma en un entorno de
firma separado y limpio, con una CLI de Luxel instalada fuera de la app y ejecutada directamente con Node
(nunca `npm run` ni `npx` allí), como describe la [guía de producción](production.md#build-and-verify):

```sh
npm run build
# en el entorno de firma, con LUXEL_SIGNING_KEY desde tu almacén de secretos:
node /ruta/a/signing-tools/node_modules/@luxel-framework/cli/dist/src/cli.js sign --root /ruta/a/prepared-build
```

Despliega la compilación firmada. Configura `LUXEL_HOSTS` con los nombres de host públicos,
`LUXEL_PROVENANCE_KEYS` con la entrada de clave pública que devuelve `luxel keygen` y
`LUXEL_VIEW_KEYS` con una entrada `kid:base64secret` de al menos 32 bytes aleatorios. Usa las
mismas claves de vista del almacén de secretos en todos los nodos.

```sh
npm start
```

- `npm start` ejecuta `luxel-host luxel.config.json` en modo de producción. Escucha en `PORT` (8080 por defecto).
- Pon TLS delante: la cookie de sesión es `__Host-…; Secure`.
- En producción no hay usuario de demostración. Sustituye `server/users.mjs` y
  `server/contacts.mjs` por tu base de datos.

Antes de desplegar más de un nodo, lee [Production](production.md) y [Sessions](sessions.md).

Esta beta no tiene comando de despliegue: se despliega a mano, siguiendo [Production](production.md).
`luxel deploy init` (un Dockerfile, la lista de ajustes) y `luxel doctor` (un entorno de producción
comprobado antes de arrancar) llegan en una beta posterior.

## Siguiente

- [Concepts](concepts.md) explica qué pasó en cada paso.
- [Views](views.md), [Forms](forms.md) y [Collections](collections.md) cubren los componentes.
- [Screens](screens.md) cubre el archivo de pantalla: estado, mensajes, políticas, eventos y rutas.
- [Server](server.md) cubre `ctx`, y la forma anterior con `defineLoad` y `defineEvent`.

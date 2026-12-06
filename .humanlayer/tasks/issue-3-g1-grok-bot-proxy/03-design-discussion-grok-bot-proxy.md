---
task: issue-3-g1-grok-bot-proxy
type: design-discussion
repo: ram4-dev/r4code
branch: agent/issue-3-g1-verificar-ida-y-vuelta-e-historial-co-7lpu
sha: fc1f6e09e8893f44f8274f27612e50995267cf6c
---

# Design discussion · G1 · Ensayo de proxy con un Grok Bot de la cuenta real

## Summary of change request

G1 es un ensayo, no una entrega de producto. Con un Grok Bot existente de la cuenta real, y con autorización, hay que probar envío y respuesta desde R4Code, la identidad del bot, el historial, los eventos espontáneos, la revocación, el reintento de un envío incierto y la voz. El resultado es una matriz de capacidades con veredicto por operación, el entorno probado y la lista de lo que bloquea P1 o P2 si la prueba falla. El conector de producto es P1 y queda fuera.

## Current State

- Desde R4Code (y T3) solo se puede darle a un Grok Bot la dirección del servidor MCP del entorno. "Use T3 Code in another app" copia el mensaje "Add the MCP server …" y abre la app con el texto precargado. La conexión queda compartida por todos los bots de la cuenta.
- No existe ninguna forma de mandarle un mensaje a un bot ni de leer su conversación desde R4Code.
- Según la documentación pública, la única entrada desde afuera es una rutina con webhook. Recibe un POST con clave Bearer, el `200` significa "aceptado" y la respuesta del bot se ve solo en el chat de la app oficial. No hay API de historial, no hay ID de conversación, no hay rotación ni revocación de la clave y la voz existe solo dentro de la app.
- Esta máquina no tiene cuenta, credencial, CLI ni conector de Grok Bot. El perfil del repo prohíbe usar cuentas personales sin autorización para el ensayo, publicar credenciales o transcripciones privadas y desplegar.
- El repo no tiene ninguna matriz de capacidades previa ni un lugar definido para la "decisión escrita de capacidad" que exige el plan.

## Desired End State

- Un documento versionado de capacidades de Grok Bot. Lleva una fila por operación y transporte, veredicto, evidencia, duplicados y latencia. Agrega el entorno probado (cuenta anonimizada, versión de la app, plataforma, fecha) y una sección "Qué bloquea P1/P2". P1 y P2 se apoyan en ese documento.
- Cada fila tiene dos columnas de origen. La columna **documentado** la completa el agente con citas. La columna **observado** sale del ensayo con la cuenta real. Una fila sin observación dice "pendiente de cuenta". No se le asigna veredicto.
- El ensayo se puede repetir. Hay un guion corto de tramos, con quién ejecuta cada uno (agente en el host o dueño en la app oficial), mensajes sintéticos con ID de correlación y un registro local sin secretos.
- La issue cierra cuando las filas obligatorias tienen observación real. Son: identidad, envío, respuesta literal, retorno, continuación, cierre y regreso, eco, espontáneos, historial, revocación, reintento y voz.

## What we're not doing

- Ningún conector, servicio, contrato, migración ni UI de producto (es P1). No se toca `apps/` ni `packages/`.
- No vamos a usar el gateway local no oficial que describe el foro (puerto 1340) ni a automatizar la UI oficial, salvo que el dueño lo decida (ver Q5).
- No hay llamadas telefónicas reales ni prueba de voz genérica. Una API de voz genérica no prueba la identidad del bot.
- No se prueba dots (es D1), aunque se comparte el vocabulario de veredictos para que P2 compare.
- No se agregan tests permanentes. Un ensayo de proveedor externo no supera la barra de `15_testing.md`.
- No se crean cuentas, suscripciones ni conexiones nuevas en la cuenta del dueño sin su autorización explícita.

## Proposed End State Architecture

### Forma de los datos

El resultado cruza un límite: G1 lo produce y P1, P2 y D1 lo consumen. Se consideraron dos formas.

**Forma A · Bitácora por tramo.** Es un relato cronológico de cada tramo del guion, con capturas y notas.

```
## Tramo 3 · cerrar y volver
Cerré la app 10:42, volví 10:50, vi …
```

Quien consume tiene que releer todo y deducir cada capacidad. El estado "¿Grok soporta historial?" queda repartido entre varios tramos. D1 escribiría otra bitácora con otra estructura y P2 no podría compararlas.

**Forma B · Matriz operación × transporte (elegida).**

```
Veredicto = soportado | parcial | no soportado | no documentado | bloqueado | pendiente de cuenta

Fila {
  operación        // identidad, enviar, respuesta literal, retorno, continuar, cerrar y volver,
                   // eco, espontáneos, historial previo, revocación, reintento incierto,
                   // DM, voz en app, retorno de audio, límites
  transporte       // rutina webhook | MCP de R4Code (retorno) | DM oficial | app oficial | voz en app
  documentado      // cita docs.grok.com o "sin documentación"
  observado        // ID de correlación G1-<tramo>-<n>-<uuid8> + qué se vio, o "pendiente de cuenta"
  veredicto        // Veredicto
  duplicados       // cuántas veces aparece un envío repetido
  latencia         // proveedor (POST → mensaje visible) y agregada por R4Code, por separado
  condición        // cuenta, plan, versión de la app, plataforma
}
Entorno     { cuenta (alias), plan, versión app, SO, host R4Code y SHA, fecha }
Bloqueos    { operación requerida por P1/P2 → veredicto → efecto (bloquea / degrada / etiqueta) }
```

B deja un solo dueño por capacidad: la fila. Quien consume solo necesita saber qué operación le interesa. P1 lee las filas "enviar", "respuesta literal" y "retorno". P2 lee la columna de veredicto para decidir qué habilitar en la UI. D1 copia el esquema para su proveedor. Las capturas y los IDs de correlación cuelgan de la fila como evidencia, sin ser el formato.

### Flujo del ensayo

```
           (agente, host OVH)                       (Grok Bot, cuenta real)            (dueño)
POST webhook  ── curl -H @hdr, 8 s, 1 intento ──▶  rutina G1 (bot elegido)
  body {cid, tramo, texto}                           │  prompt: tratar body como datos,
  registro local: cid, intento, status, ms           │  responder literal "eco <cid>"
                                                     ├──▶ chat de la app oficial ──────▶ observa / captura
                                                     └──▶ (si Q3=A) t3_thread_send ──▶ thread G1 en servidor R4Code
                                                            texto literal "eco <cid>"     de ensayo aislado
dueño: continuar desde la app, cerrar y volver, borrar rutina (revocación), voz en app
agente: repetir el mismo cid (incierto) → dueño cuenta runs/mensajes duplicados
```

### Entregable

1. `docs/r4code/proxy-grok-bot.md`: la matriz (forma B) con la columna documentado completa, el entorno, los bloqueos para P1 y P2 y un guion de no más de 15 líneas para repetir el ensayo. La fila G1 de `docs/r4code/plan.md` lo enlaza.
2. Fase A (agente, sin cuenta): documento con veredictos documentales y filas observadas en "pendiente de cuenta". La issue pasa a `agent:question` con Q1–Q6.
3. Fase B (dueño y agente, con cuenta): se ejecutan los tramos, se completa la columna observado y se asigna veredicto por fila. Se abre una sola PR con la evidencia de ambas fases.

## Decisiones tomadas

1. **Sin código de producto.** El ticket y el plan definen G1 como ensayo y P1 como conector. YAGNI. El único artefacto ejecutable es un comando `curl` del guion.
2. **No se construye una herramienta de envío; alcanza con `curl` y un archivo de headers.** Prototipo: un servidor de eco local recibió `Authorization: Bearer …` y `X-Automation-Key` desde `curl --max-time 8 -H @hdr` (curl 8.18.0, archivo 0600). Devolvió `200` y la latencia con `-w '%{http_code} %{time_total}'`. La clave nunca aparece en el argv del proceso, algo que importa porque varios agentes comparten la máquina. Un script propio no agrega nada que P1 vaya a reutilizar.
3. **La decisión de capacidad vive en `docs/r4code/proxy-grok-bot.md`.** `docs/r4code/` es la carpeta de diseño del fork. El plan pide "una decisión escrita de capacidad" y registrar el resultado antes de habilitar el producto (plan, líneas 11 y 135). La carpeta `.humanlayer/` es material de trabajo y un comentario en la issue no queda versionado junto al código que lo usa. D1 crea su hermano `proxy-dots.md` con el mismo esquema.
4. **Mensajes sintéticos con ID de correlación `G1-<tramo>-<n>-<uuid8>` y respuesta literal pedida en el prompt de la rutina.** Así se verifica la respuesta literal sin exponer contenido privado. Sigue el patrón de `make-bot-ui` (body como datos no confiables, campos nombrados en el prompt).
5. **El registro local guarda solo `cid`, tramo, intento, timestamp, status HTTP y latencia.** Va en el scratchpad o en `/tmp` del agente, fuera del repo, y nunca guarda clave ni texto de la conversación. El plan (línea 46) excluye secretos y contenido privado de los logs.
6. **Cualquier servidor R4Code que participe corre con estado aislado** (`T3CODE_DEV_SEED=0`, directorio propio, proyecto vacío), nunca contra `~/.t3/userdata`. Lo exigen AGENTS.md ("Writing to the live install") y el perfil (verificar).
7. **Revocación de webhook = borrar la rutina y crear otra.** La documentación no ofrece rotación (research A3). El tramo "repetir tras revocación" se ejecuta así: POST a la URL vieja, se espera un rechazo y se registra el código.
8. **Reintento incierto = mismo `cid` enviado dos veces con `intento` distinto.** El webhook no documenta clave de idempotencia. El dueño cuenta runs y mensajes en la app. Un duplicado no es un fallo del ensayo, es un dato que P1 necesita para su regla "reconciliar antes de reintentar" (plan, línea 44).
9. **Identidad: el webhook sí liga al bot, el MCP solo liga a la cuenta.** Cada rutina pertenece a un bot (50 por bot), así que la URL de entrada identifica al bot. La conexión MCP es compartida por todos los bots de la cuenta (nota "Shared with all your Grok Bots" en la entrada Grok Bot de la web), así que una llamada de retorno autentica la cuenta y el bot se declara a sí mismo. Se registra en la fila "identidad" como condición para P1, que tendrá que mapear rutina → bot localmente.
10. **Regla de bloqueo.** Si ningún transporte soportado logra que la respuesta literal llegue a R4Code, P1 queda bloqueado para Grok Bot y puede avanzar con dots si D1 lo prueba (plan, líneas 125 y 135). Si falta historial o eco, el canal se etiqueta "sin sincronización completa" en vez de bloquear (ticket).
11. **La issue no se cierra con evidencia documental.** Las filas obligatorias necesitan observación real. Así lo piden la aceptación del ticket y el perfil ("las pruebas con cuentas externas pendientes se identifican por separado"). Una sola PR al final, según la regla de AGENTS.md "One request is one PR".
12. **Clientes.** Las observaciones del lado oficial se hacen en la app de escritorio, que es la superficie completa según la documentación. Móvil se registra solo en las filas "voz en app" y "continuar". Los clientes de R4Code (web, móvil) no participan porque no hay UI de producto.

## Design Questions

### Q1 · Cuenta, bot y presupuesto de uso

Cada run de rutina y cada respuesta consumen el pool semanal del plan del dueño. Se calculan unos 30 runs.

- **A · Cuenta real del dueño, un bot existente que el dueño elija, autorización escrita para una rutina G1 desechable y un tope de 30 runs.** Usa la identidad real que pide el ticket. El riesgo es que mezcla el ensayo con conversaciones reales del bot.
- B · Cuenta de ensayo nueva y dedicada. Aísla los datos, pero cuesta una suscripción y no prueba "un bot existente de la cuenta real".
- C · El dueño ejecuta todo y el agente solo prepara el guion y la matriz. No hay acceso del agente, pero tampoco hay envío "desde R4Code" y la latencia se mide a mano.
- Para "espontáneos" solo escribe el bot primario. Hay que decidir si el bot elegido es el primario o si se observa al primario aparte.

**Recommendation:** A, con el bot primario si el dueño acepta que el ensayo aparezca en su conversación.

### Q2 · Custodia de la clave de la rutina (sender key)

- **A · El dueño la entrega con `request_secret` y `delivery: "file"`.** Queda en un archivo 0600 en el host. El agente arma un archivo de headers 0600 con `printf` (builtin), usa `curl -H @hdr` y lo borra al terminar. Al cierre se borra la rutina, lo que invalida la clave. El agente puede ejecutar los tramos de envío y medir, pero la clave reside en el host compartido durante el ensayo.
- B · La clave no sale de la Mac del dueño. El dueño corre el `curl` del guion y pega el registro sin la clave. Hay cero custodia en el host, pero no es "desde R4Code" y depende del dueño en cada tramo.

**Recommendation:** A, con la rutina borrada al final como revocación.

### Q3 · Retorno autenticado: conectar Grok Bot al MCP de R4Code

El cliente de afuera recibe todas las herramientas que no dependen de un thread, incluidas `t3_thread_send` y las de borrar proyecto. No se sabe si el cliente MCP de Grok Bot corre en la nube (necesita una URL pública) o en la desktop del dueño.

- **A · Servidor R4Code de ensayo aislado** (estado propio, proyecto vacío, thread G1 con el proveedor Replay). La concesión OAuth se hace con el flujo existente. La exposición mínima que funcione (tailnet, o túnel solo mientras dura el tramo) se apaga al terminar y la concesión se revoca. Prueba el retorno real sin exponer el entorno del dueño. Abre un endpoint MCP de forma temporal.
- B · Usar el entorno R4Code real del dueño. No requiere preparar nada, pero le da a la cuenta de Grok Bot herramientas amplias sobre proyectos reales.
- C · No probar el retorno: la fila queda "no probado" y P1 se bloquea por esa fila. No hay exposición, pero el ensayo no puede habilitar P1.

**Recommendation:** A.

### Q4 · Canal de DM y rutas no oficiales

- **A · El DM se caracteriza solo por superficies oficiales ya conectadas en la cuenta (Slack, X Chat).** Lo observa el dueño, sin conexiones nuevas. El trigger por email del bot entra solo si el dueño autoriza un remitente. El gateway local no oficial queda afuera. Respeta el ToS y no toca cuentas nuevas, aunque la fila DM puede quedar "no probado".
- B · Probar además el gateway local (`sendPrompt`). Es el único canal tipo DM directo, pero no está soportado, funciona solo en desktop y no está listo para remoto.

**Recommendation:** A.

### Q5 · Voz y puente con UI oficial

- **A · El dueño prueba voice chat en la app con el bot elegido** y registra si algún audio o transcripción sale de la app (se espera que no). El puente con UI oficial queda "bloqueado: sin soporte documentado" y no hay llamadas telefónicas. Es barato y prueba la identidad, aunque probablemente cierra la voz para P1 y P2.
- B · Además validar un puente que automatice la app oficial en un perfil dedicado (soporte, autenticación, reinicio, límites). Es la única vía de audio con el bot real, pero tiene riesgo de ToS y de bloqueo de cuenta, y usa una sesión real automatizada.
- C · Incluir una llamada telefónica (solo en EE. UU., con confirmación). Prueba otro transporte, pero hace llamadas reales con costo y es posible que no esté disponible para la cuenta.

**Recommendation:** A.

### Q6 · Publicación de la evidencia

- **A · El repo solo versiona la matriz con IDs de correlación, latencias y veredictos.** Las capturas de la app oficial se suben a la issue o PR solo después de que el dueño las revise y recorte (nombre de cuenta, otros bots, lista de conversaciones). Ninguna transcripción se versiona. Cumple el perfil, a cambio de una revisión manual por captura.
- B · Ninguna captura pública: la evidencia visual queda privada con el dueño y la matriz cita "visto por el dueño, fecha". Hay cero exposición, pero un tercero no puede verificar.

**Recommendation:** A.

## Resolved Design Questions

(vacío)

## Patterns to follow

**Envío a la rutina (actual, `tooling/pstack/skills/make-bot-ui/SKILL.md`)**

```
POST <url de la rutina>   Content-Type: application/json
Authorization: Bearer <key>   X-Automation-Key: <key>
timeout 8 s, un intento, sin reintento. 200 = la rutina despertó.
```

**Propuesto (guion del ensayo, probado contra un eco local)**

```sh
umask 077
printf 'Authorization: Bearer %s\nX-Automation-Key: %s\nContent-Type: application/json\n' \
  "$(cat "$KEY_FILE")" "$(cat "$KEY_FILE")" > "$HDR"
curl -sS -o /dev/null --max-time 8 -H @"$HDR" -w '%{http_code} %{time_total}\n' \
  --data '{"cid":"G1-enviar-1-ab12cd34","tramo":"enviar","texto":"eco"}' "$ROUTINE_URL"
rm -f "$HDR"
```

**Credencial (actual, `request_secret` con `delivery: "file"`)**: el valor va a un archivo 0600 en un directorio 0700 del secret store. El agente lo lee por ruta y no lo imprime (`apps/server/src/secrets/SecretRequests.ts`).

**Fila de la matriz (propuesto)**

| Operación         | Transporte           | Documentado                                                          | Observado           | Veredicto           | Duplicados | Latencia prov. / R4Code | Condición |
| ----------------- | -------------------- | -------------------------------------------------------------------- | ------------------- | ------------------- | ---------- | ----------------------- | --------- |
| Respuesta literal | rutina webhook → app | "la respuesta aparece en el chat de la app" (chat-and-collaboration) | pendiente de cuenta | pendiente de cuenta | —          | —                       | —         |

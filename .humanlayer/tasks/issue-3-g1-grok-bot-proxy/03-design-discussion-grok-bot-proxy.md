---
task: issue-3-g1-grok-bot-proxy
type: design-discussion
repo: ram4-dev/r4code
branch: agent/issue-3-g1-verificar-ida-y-vuelta-e-historial-co-7lpu
sha: c9b13699c
status: resuelto
---

# Design discussion · G1 · Ensayo de proxy con un Grok Bot de la cuenta real

## Summary of change request

G1 es un ensayo, no una entrega de producto. Con un Grok Bot existente de la cuenta real, y con autorización, hay que probar envío y respuesta desde R4Code, la identidad del bot, el historial, los eventos espontáneos, la revocación, el reintento de un envío incierto y la voz. El resultado es una matriz de capacidades con veredicto por operación, el entorno probado y la lista de lo que bloquea P1 o P2 si la prueba falla. El conector de producto es P1 y queda fuera.

## Current State

- Desde R4Code (y T3) solo se puede darle a un Grok Bot la dirección del servidor MCP del entorno. "Use T3 Code in another app" copia el mensaje "Add the MCP server …" y abre la app con el texto precargado. La conexión queda compartida por todos los bots de la cuenta (`apps/web/src/components/mcp/mcpApps.ts:90-104`). Si el entorno no tiene dirección pública, el asistente ofrece encender un túnel de T3 Connect (`UseInAnotherAppDialog.tsx:416,471`). Los clientes autorizados se ven y se revocan en Settings → Sharing & access (`AuthorizedClientsSettings.tsx`).
- No existe ninguna forma de mandarle un mensaje a un bot ni de leer su conversación desde R4Code.
- Según la documentación pública, la única entrada desde afuera es una rutina con webhook. Recibe un POST con clave Bearer, el `200` significa "aceptado" y la respuesta del bot se ve solo en el chat de la app oficial. No hay API de historial, no hay ID de conversación, no hay rotación ni revocación de la clave y la voz existe solo dentro de la app.
- El host OVH no tiene cuenta, credencial, CLI ni conector de Grok Bot. La cuenta y la app oficial están en la Mac del dueño, que es un entorno T3 vinculado ("MacBook Air de Ramiro", macOS arm64, alcanzable, acceso completo, Claude Opus 5.5 disponible).
- El repo no tiene ninguna matriz de capacidades previa ni un lugar definido para la "decisión escrita de capacidad" que exige el plan.

## Desired End State

- Un documento versionado de capacidades de Grok Bot. Lleva una fila por operación y transporte, veredicto, evidencia, duplicados, latencia y alcance de sincronización. Agrega el entorno probado (cuenta anonimizada, versión de la app, plataforma, fecha) y una sección "Qué bloquea P1/P2". P1 y P2 se apoyan en ese documento.
- Cada fila tiene dos columnas de origen. La columna **documentado** la completa el agente con citas. La columna **observado** sale del ensayo con la cuenta real. Una fila sin observación dice "pendiente de cuenta" y no recibe veredicto.
- El ensayo se puede repetir. Un guion autocontenido lo ejecuta una sesión de T3 en la Mac, con mensajes sintéticos con ID de correlación, un registro local sin secretos y los pasos humanos marcados.
- La issue cierra cuando las filas obligatorias tienen observación real. Son: identidad, envío, respuesta literal, retorno, continuación, eco, cierre y regreso, espontáneos, historial, reintento, revocación, DM y voz.

## What we're not doing

- Ningún conector, servicio, contrato, migración ni UI de producto (es P1). No se toca `apps/` ni `packages/`.
- No se usa el gateway local no oficial que describe el foro (puerto 1340) ni se automatiza la UI oficial (Q4, Q5).
- No hay llamadas telefónicas ni prueba de voz genérica. Una API de voz genérica no prueba la identidad del bot (Q5).
- No se prueba dots (es D1), aunque se comparte el vocabulario de veredictos para que P2 compare.
- No se agregan tests permanentes. Un ensayo de proveedor externo no supera la barra de `15_testing.md`.
- No se crean cuentas ni suscripciones. Las conexiones nuevas (rutina G1, concesión MCP, túnel si hiciera falta) las autoriza el dueño en la Mac y se deshacen al final.
- El host OVH no recibe la clave de la rutina, no ejecuta tramos con la cuenta y no levanta servidores.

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
Veredicto = soportado | parcial | no soportado | bloqueado | no probado | pendiente de cuenta

Fila {
  operación        // identidad, enviar, respuesta literal, retorno, continuar, eco del mensaje externo,
                   // cerrar y volver, historial previo, espontáneos, reintento incierto, revocación,
                   // DM, voz en app, retorno de audio, puente UI oficial, llamada telefónica, límites
  transporte       // rutina webhook | MCP de R4Code (retorno) | app oficial | DM oficial | voz en app
  documentado      // cita docs.grok.com o "sin documentación"
  observado        // ID de correlación G1-<tramo>-<n>-<uuid8> + qué se vio, o "pendiente de cuenta"
  veredicto        // Veredicto (+ motivo si es bloqueado o no probado)
  duplicados       // cuántas veces aparece un envío repetido, por lado (app, R4Code)
  latencia         // proveedor (POST → mensaje en R4Code) y agregada por R4Code, por separado
  alcanceSync      // completo | sin sincronización completa | n/a
  condición        // cuenta, plan, versión de la app, plataforma, bot primario o no
}
Entorno     { cuenta (alias), plan, versión app, macOS, entorno R4Code y versión, fecha }
Bloqueos    { operación requerida por P1/P2 → veredicto → efecto (bloquea / degrada / etiqueta) }
```

B deja un solo dueño por capacidad: la fila. Quien consume solo necesita saber qué operación le interesa. P1 lee "enviar", "respuesta literal", "retorno" y "reintento incierto". P2 lee la columna de veredicto y el alcance de sincronización para decidir qué habilitar en la UI. D1 copia el esquema para su proveedor. Las capturas y los IDs de correlación cuelgan de la fila como evidencia, sin ser el formato.

### Quién ejecuta qué

```
coordinador (OVH) ── delegate_task(guion textual) ──▶ sesión T3 en la Mac (Claude Opus 5.5)
                                                        │  pregunta al dueño: AskUserQuestion / request_secret
                                                        ▼
POST webhook  ── curl -H @hdr, 8 s, 1 intento ──▶  rutina G1 del bot elegido
  body {cid, tramo, intento, pedido}                  │ instrucción: body = datos; responder "eco <cid>"
  registro local en la Mac: cid, t0, http, s          ├──▶ chat de la app oficial ─────▶ dueño observa / captura
                                                      └──▶ t3_thread_send(clientRequestId=cid)
                                                             ──▶ thread "G1 retorno" en el entorno R4Code real
                                                                 (la sesión lo lee con t3_thread_read: createdAt)
dueño: elegir bot, crear rutina, aprobar OAuth, continuar en la app, cerrar y volver, DM, voz,
       borrar rutina y revocar la concesión
sesión: envíos, mediciones, reintento incierto, evidencia en la issue #3, informe de vuelta
implementador (OVH): documento fase A antes; vuelca el informe después
```

### Entregable

1. `docs/r4code/proxy-grok-bot.md`: la matriz (forma B), el entorno, los bloqueos para P1 y P2 y un guion resumido de no más de 15 líneas. La sección G1 de `docs/r4code/plan.md` lo enlaza.
2. Fase A (implementador, sin cuenta): documento con la columna documentado completa y las filas observadas en "pendiente de cuenta".
3. Fase B (sesión en la Mac con el dueño): se ejecuta el guion de la spec técnica, se sube la evidencia a la issue #3 y se devuelve un informe con formato fijo.
4. Fase C (implementador): vuelca el informe en la matriz, asigna veredictos y completa los bloqueos. Una sola PR con las tres fases.

## Decisiones tomadas

1. **Sin código de producto.** El ticket y el plan definen G1 como ensayo y P1 como conector. YAGNI. Lo único ejecutable es una función de shell del guion que envuelve `curl`.
2. **No se construye una herramienta de envío; alcanza con `curl` y un archivo de headers.** Prototipo: un servidor de eco local recibió `Authorization: Bearer …` y `X-Automation-Key` desde `curl --max-time 8 -H @hdr` (curl 8.18.0, archivo 0600). Devolvió `200` y la latencia con `-w '%{http_code} %{time_total}'`. La clave nunca aparece en el argv del proceso (`printf` es builtin en bash y zsh). Un script propio no agrega nada que P1 vaya a reutilizar.
3. **La decisión de capacidad vive en `docs/r4code/proxy-grok-bot.md`.** `docs/r4code/` es la carpeta de diseño del fork. El plan pide "una decisión escrita de capacidad" y registrar el resultado antes de habilitar el producto (plan, líneas 11 y 135). `.humanlayer/` es material de trabajo y un comentario en la issue no queda versionado junto al código que lo usa. D1 crea su hermano `proxy-dots.md` con el mismo esquema.
4. **Mensajes sintéticos con ID de correlación `G1-<tramo>-<n>-<uuid8>` y respuesta literal pedida en la instrucción de la rutina.** Así se verifica la respuesta literal sin exponer contenido privado. Sigue el patrón de `make-bot-ui` (body como datos no confiables, campos nombrados en la instrucción).
5. **El registro local guarda solo `cid`, tramo, intento, timestamp, status HTTP y latencia.** Vive en un directorio temporal 0700 de la Mac, fuera de cualquier repo, y nunca guarda clave, URL ni texto de la conversación. El plan (línea 46) excluye secretos y contenido privado de los logs.
6. **No se levanta ningún servidor.** El retorno usa el entorno R4Code real del dueño (Q3). En la Mac la sesión crea un proyecto vacío "G1 ensayo Grok Bot" con un thread "G1 retorno" para que los mensajes sintéticos no se mezclen con trabajo real. El host OVH no toca `~/.t3/userdata`.
7. **Revocación de webhook = borrar la rutina.** La documentación no ofrece rotación (research A3). El tramo de revocación envía un POST a la URL vieja y registra el código. Va al final del guion, así el estado final queda sin rutina y sin concesión, sin volver a vincular.
8. **Reintento incierto = mismo `cid` con un primer intento cortado por timeout del cliente.** El primer `curl` usa `--max-time 0.3`, así quien envía no sabe si llegó. El segundo repite el `cid`. El webhook no documenta clave de idempotencia. Del lado de R4Code, la instrucción de la rutina pasa `clientRequestId = cid` a `t3_thread_send`, que el servidor usa como clave de pedido (`OrchestratorMcpService.ts:1973`). El ensayo cuenta duplicados en los runs de la rutina, en el chat oficial y en el thread. Un duplicado es un dato para la regla "reconciliar antes de reintentar" de P1 (plan, línea 44), no un fallo del ensayo. Prototipo de `g1_post` (bash, curl 8.18.0) contra un eco local que tarda 0,5 s: el intento con `--max-time 0.3` llegó al servidor con la clave correcta y el cliente registró `000` y `curl_rc 28`. Es exactamente el caso incierto. El archivo de headers quedó borrado.
9. **Identidad: el webhook liga al bot, el MCP solo liga a la cuenta.** Cada rutina pertenece a un bot (50 por bot), así que la URL identifica al bot. La conexión MCP es compartida por todos los bots de la cuenta ("Shared with all your Grok Bots"), así que una llamada de retorno autentica la cuenta y el bot se declara a sí mismo. El ID estable que se registra es el del Share link (`grokbot://app/v1/prompt?id=<bot-id>`). P1 tendrá que mapear rutina → bot localmente.
10. **Regla de bloqueo.** Si ningún transporte soportado logra que la respuesta literal llegue a R4Code, P1 queda bloqueado para Grok Bot y puede avanzar con dots si D1 lo prueba (plan, líneas 125 y 135). Si falta historial o eco, el canal se etiqueta "sin sincronización completa" en vez de bloquear (ticket). Si la rutina no corre con la app oficial cerrada, P1 queda degradado ("requiere la app abierta"), no bloqueado.
11. **La issue se cierra con evidencia documental (Q7).** Las filas que la documentación no resuelve quedan `bloqueado: requiere pasos del dueño en la app oficial`, y P1 para Grok Bot queda bloqueado hasta que alguien haga esos pasos. Una sola PR ("One request is one PR").
12. **Clientes.** Las observaciones del lado oficial se hacen en la app de escritorio de la Mac, que es la superficie completa según la documentación. Móvil se registra solo en "voz en app" y "continuar" si el dueño lo tiene a mano. Los clientes de R4Code (web, móvil) no participan porque no hay UI de producto.
13. **Cerrar el cliente R4Code no puede matar la sesión que ejecuta el guion.** La sesión corre en el servidor de la Mac. Si el cliente que el dueño usa aloja ese servidor (la app de escritorio sin servicio de fondo), en el tramo "cerrar y volver" se cierra solo la app oficial y se anota el motivo. Se deduce de que el escritorio empaqueta el servidor (AGENTS.md, "Desktop … bundles the server runner").
14. **Presupuesto.** Tope de 30 runs de rutina. El guion consume unos 10. La sesión lleva la cuenta y se detiene ante `Automation run rate limit exceeded` o al llegar al tope.

## Design Questions

(ninguna abierta)

## Resolved Design Questions

### Q1 · Cuenta, bot y presupuesto de uso

**Opción elegida:** cuenta real del dueño, operada por una sesión de T3 en su Mac. El coordinador delega con `delegate_task` al entorno "MacBook Air de Ramiro". La sesión usa la cuenta y la app que hay en la Mac. Le pregunta al dueño ahí mismo, con su propio `AskUserQuestion` o `request_secret`, qué bot usar, si autoriza la rutina G1 y los pasos que solo puede hacer una persona (continuar en la app oficial, cerrar y volver, DM, voz, borrar la rutina, revocar). Tope de 30 runs. **Rationale:** el ticket pide "un bot existente de la cuenta real" y la cuenta solo existe en la Mac. La sesión remota mide y envía "desde R4Code" sin que la cuenta pase por el host OVH. **Patrón:** delegación entre entornos vinculados (`delegate_task`) y preguntas al usuario desde la sesión que necesita la respuesta.

Descartadas: cuenta de ensayo nueva (cuesta una suscripción y no prueba un bot existente), y que el dueño ejecute todo a mano (sin envío desde R4Code y con latencias medidas a ojo). La recomendación sobre el bot primario se mantiene como pregunta de la sesión al dueño, porque solo el primario genera eventos espontáneos.

### Q2 · Custodia de la clave de la rutina (sender key)

**Opción elegida:** `request_secret` con `delivery: "file"`, pedido por la sesión de la Mac. La clave queda en un archivo 0600 de la Mac y nunca llega al host OVH. La función del guion arma un archivo de headers 0600 con `printf`, llama `curl -H @hdr` y lo borra después de cada envío. Al final se borran los archivos de la clave y de la URL, y se borra la rutina, lo que invalida la clave. **Rationale:** combina el envío automatizado de la opción A con la custodia de la opción B (la clave no sale de la Mac). **Patrón:** `request_secret` de `apps/server/src/secrets/SecretRequests.ts` más `curl -H @archivo`, probado contra un eco local.

Descartadas: clave en un archivo del host OVH (custodia en una máquina compartida por varios agentes) y `curl` a mano por el dueño (no es "desde R4Code").

### Q3 · Retorno autenticado: conectar Grok Bot al MCP de R4Code

**Opción elegida:** el entorno R4Code real del dueño. La sesión de la Mac abre "Use T3 Code in another app" → Grok Bot sobre ese entorno y el dueño aprueba la concesión OAuth. El bot devuelve el texto con `t3_thread_send` a un thread dedicado "G1 retorno". **Riesgo aceptado por el dueño:** la cuenta de Grok Bot (todos sus bots) recibe durante el ensayo las herramientas MCP del entorno real, incluidas las de enviar a threads y borrar proyectos. Mitigación: thread dedicado, mensajes sintéticos, instrucción de la rutina limitada a una herramienta. Si el asistente pide encender un túnel de T3 Connect que no estaba encendido, la sesión le pregunta al dueño y lo apaga al final. **Estado inverso:** al terminar, el dueño revoca la concesión en Settings → Sharing & access y la sesión verifica que un retorno posterior falla. **Rationale:** es la decisión del dueño, y es la configuración que P1 va a encontrar en producción. **Patrón:** flujo existente de `mcpApps.ts` (entrada `grok-bot`) y `AuthorizedClientsSettings.tsx` para revocar.

Descartadas: servidor de ensayo aislado (más preparación y exposición temporal, y no es el entorno real) y no probar el retorno (bloquea P1 de entrada).

### Q4 · Canal de DM y rutas no oficiales

**Opción elegida:** solo canales oficiales ya conectados en la cuenta (Slack, X Chat). El trigger por email del bot entra solo si el dueño autoriza un remitente. Sin gateway local no oficial. Si no hay ningún canal conectado, la fila DM queda "no probado: sin canal oficial conectado". **Rationale:** respeta el ToS y no abre conexiones nuevas, y un DM que no vuelve a R4Code ya es un dato para P1. **Patrón:** "personal bot DM from Slack → reply in the app chat" (`chat-and-collaboration`).

Descartado: gateway local `sendPrompt` (no soportado, solo desktop, no apto para remoto).

### Q5 · Voz y puente con UI oficial

**Opción elegida:** solo voice chat dentro de la app con el bot elegido. La fila "puente UI oficial" queda "bloqueado: sin soporte documentado". Sin llamadas telefónicas. El dueño registra si algún audio o transcripción sale de la app (se espera que no). **Rationale:** prueba la identidad del bot con costo cero y sin riesgo de cuenta. **Patrón:** voice chat documentado en `mobile` (v1.18+) y desktop.

Descartadas: automatizar la app oficial en un perfil dedicado (riesgo de ToS y de bloqueo) y llamada telefónica (solo EE. UU., llamada real con costo).

### Q6 · Publicación de la evidencia

**Opción elegida:** la evidencia (capturas y registro) se sube a la issue #3 sin revisión previa del dueño. El repo versiona solo la matriz con IDs de correlación, latencias y veredictos. Ninguna clave, URL de rutina, token ni archivo de secreto aparece en ningún lado: ni en el repo, ni en la issue, ni en capturas, ni en el registro. Por eso no se captura el panel de la rutina con la clave visible. **Rationale:** decisión del dueño. Los mensajes son sintéticos, así que la evidencia no expone conversaciones privadas. **Patrón:** AGENTS.md ("Upload PR evidence to GitHub—never commit … screenshots").

Descartadas: revisión y recorte previos por el dueño (ya no hace falta) y evidencia solo privada (un tercero no puede verificar).

### Q7 · Cierre sin ensayo con la cuenta

**Opción elegida (2026-12-08):** "Cerrar G1 con lo documental". La PR lleva la matriz que sale de la documentación y de lo observado en la Mac sin tocar la cuenta. Las operaciones que necesitan la cuenta quedan `bloqueado: requiere pasos del dueño en la app oficial`. P1 para Grok queda bloqueado hasta que alguien haga esos pasos. **Rationale:** decisión del dueño. Antes había pedido que los pasos humanos los hiciera un agente ("Deja de pedirme esas cosas hacelo vos"), y solo él puede mandar el mensaje al bot y aprobar la concesión OAuth en la app oficial. **Patrón:** veredicto `bloqueado` con motivo (spec funcional, vocabulario).

Descartadas: usar el gateway local no oficial de la app y leer las claves de rutina que la app guarda en la Mac (ruta no oficial, ver Q4), e intentar un DM por X Chat con Aside (un agente manejando la sesión personal del dueño).

## Patterns to follow

**Envío a la rutina (actual, `tooling/pstack/skills/make-bot-ui/SKILL.md`)**

```
POST <url de la rutina>   Content-Type: application/json
Authorization: Bearer <key>   X-Automation-Key: <key>
timeout 8 s, un intento, sin reintento. 200 = la rutina despertó.
```

**Propuesto (guion del ensayo, probado contra un eco local)**: función `g1_post` de `05-spec-tecnica-grok-bot-proxy.md` §4.3. Arma los headers con `printf` en un archivo 0600, llama `curl -H @hdr`, borra el archivo y registra solo `cid`, tramo, intento, `t0`, status y segundos.

**Credencial (actual, `request_secret` con `delivery: "file"`)**: el valor va a un archivo 0600 en un directorio 0700. La sesión lo lee por ruta y no lo imprime (`apps/server/src/secrets/SecretRequests.ts`).

**Retorno (actual, `t3_thread_send`)**: `threadId`, `message` y `clientRequestId` opcional, usado como clave de pedido (`apps/server/src/mcp/OrchestratorMcpService.ts:1973`).

**Fila de la matriz (propuesto)**

| Operación         | Transporte           | Documentado                                                          | Observado           | Veredicto           | Duplicados | Lat. proveedor | Lat. R4Code | Alcance sync | Condición |
| ----------------- | -------------------- | -------------------------------------------------------------------- | ------------------- | ------------------- | ---------- | -------------- | ----------- | ------------ | --------- |
| Respuesta literal | rutina webhook → app | "la respuesta aparece en el chat de la app" (chat-and-collaboration) | pendiente de cuenta | pendiente de cuenta | —          | —              | —           | —            | —         |

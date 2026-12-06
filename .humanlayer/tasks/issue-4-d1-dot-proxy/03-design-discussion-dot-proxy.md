---
task: issue-4-d1-dot-proxy
type: design-discussion
repo: ram4-dev/r4code
branch: agent/issue-4-d1-verificar-ida-y-vuelta-e-historial-co-l64c
sha: c61acfa85
status: preguntas abiertas
---

# Design discussion · D1 · Ensayo de proxy con un dot de ChatGPT

## Summary of change request

D1 es un ensayo, no una entrega de producto. Hay que tomar un dot existente y vincularlo por un canal admitido, con una cuenta autorizada para el ensayo. Después se prueba qué puede leer y escribir R4Code en nombre de esa cuenta y cómo se revoca. La continuidad con ChatGPT y la llamada con el dot se caracterizan por separado. El entregable tiene tres partes: una matriz de capacidades por operación y transporte, el entorno probado y un veredicto por operación. También dice qué bloquea a P1 y a P2 si una operación falla. El conector de producto es P1 y queda fuera.

## Current State

- R4Code no tiene ninguna forma de mandarle un mensaje a un dot ni de leer su conversación. Tampoco existe un conector a otro chat externo ni un modelo de "vínculo con cuenta remota". Lo único parecido es el peer link entre entornos de T3, que vincula entornos y no cuentas de terceros.
- Según la documentación pública, un dot es el agente personal de una cuenta de ChatGPT. Hay uno por cuenta o miembro, se identifica con un handle `@usuario-nombre` y solo su dueño puede darle órdenes. Solo los admins de Enterprise ven un dot ID.
- Para un tercero no existe API, webhook, MCP entrante, Apps SDK ni link compartido. Los canales del usuario son la UI de ChatGPT (web de escritorio, app de escritorio y móvil), Slack (DM o mención, y por defecto el dot solo responde al dueño), mensajes de texto (beta Pro en EE. UU., Canadá y México) y atajos de iOS o CarPlay, que abren la app.
- La memoria del dot es compartida entre canales. Slack muestra solo los mensajes intercambiados en Slack.
- La voz existe solo dentro de la app oficial (botón de teléfono). La Realtime API es genérica y no tiene la identidad ni el contexto del dot.
- Los Terms of Use de OpenAI prohíben "Automatically or programmatically extract data or Output".
- El navegador de preview de escritorio tiene perfiles persistentes por partición, importación de cookies y automatización CDP expuesta a agentes como tools `preview_*`. Los passkeys solo funcionan en macOS empaquetado.
- Este host es un servidor Linux sin micrófono, sin iPhone, sin cuenta de ChatGPT, sin workspace de Slack de ensayo y sin perfil de navegador con sesión iniciada. El agente no puede completar un login con 2FA ni hablar por micrófono.
- El repo no tiene una matriz de capacidades previa. El ensayo hermano G1 (issue #3, aún sin mergear) eligió `docs/r4code/proxy-grok-bot.md` con un esquema de matriz operación × transporte.

## Desired End State

- `docs/r4code/proxy-dots.md` está versionado con el mismo esquema y el mismo vocabulario de veredictos que el documento de G1. Tiene una fila por operación y transporte, el entorno probado (cuenta con alias, plan, región, versiones, fecha), una sección "Qué bloquea P1/P2" y un guion resumido. La sección D1 de `docs/r4code/plan.md` lo enlaza.
- Cada fila separa lo **documentado**, completado por el agente con citas, de lo **observado** en el ensayo con la cuenta. Una fila sin observación dice "pendiente de cuenta" y no recibe veredicto.
- Las filas que solo dependen de la documentación (API inexistente, texting fuera de alcance, voz fuera de la app) quedan resueltas desde la fase A.
- La issue #4 recibe la evidencia: IDs de correlación, latencias y capturas sin secretos ni conversaciones privadas.
- La issue cierra cuando las filas obligatorias tienen observación real o un veredicto "bloqueado" con motivo. Las obligatorias son: vincular, identidad, enviar, respuesta literal, continuar en ChatGPT, retorno del mensaje externo, cerrar y volver, espontáneos, historial previo, revocación, reintento, llamada y retorno de audio.

## What we're not doing

- Ningún conector, servicio, contrato, migración ni UI de producto (eso es P1). No se toca `apps/` ni `packages/`.
- Ningún test permanente. Un ensayo contra un proveedor externo no pasa la barra de `15_testing.md`. Los scripts de prueba viven fuera del worktree y no se commitean.
- No se usa la Realtime API ni otra API de voz genérica, porque no prueba la identidad del dot.
- No se prueba texting por iMessage/RCS, Shortcuts, CarPlay, Teams, email ni la Compliance API. Reciben veredicto documental (Decisión 2).
- No se despliega nada ni se levantan servidores en este host. No se toca `~/.t3/userdata`.
- No se crean cuentas ni suscripciones sin respuesta a Q1.
- No se prueba Grok Bot (es G1). Se comparte el vocabulario para que P2 pueda comparar.

## Proposed End State Architecture

### Forma de los datos

El resultado cruza un límite: D1 lo produce y lo consumen P1, P2 y la comparación con G1. Se consideraron dos formas.

**Forma A · Bitácora por tramo del guion.** Relato cronológico con capturas.

```
## Tramo 4 · revocar
Desconecté Slack del dot 11:02, mandé D1-4-1-…, no hubo respuesta…
```

Para saber si "dots recupera historial" hay que leer varios tramos. El estado de una capacidad queda repartido y P2 no puede compararla con la bitácora de G1.

**Forma B · Matriz operación × transporte (elegida, idéntica a la de G1).**

```
Veredicto = soportado | parcial | no soportado | bloqueado | no probado | pendiente de cuenta

Fila {
  operación    // vincular, identidad, enviar, respuesta literal, continuar en ChatGPT,
               // retorno del mensaje externo, cerrar y volver, historial previo, espontáneos,
               // reintento incierto, revocación, reconexión, llamada, retorno de audio,
               // puente UI oficial, límites
  transporte   // slack-api (token de usuario) | ui-oficial (app o web) | puente-ui (perfil de preview)
               // | texting | api | realtime-api
  documentado  // cita de learn.chatgpt.com / help.openai.com, o "sin documentación"
  observado    // cid D1-<tramo>-<n>-<uuid8> + lo visto, o "pendiente de cuenta"
  veredicto    // Veredicto (+ motivo si es bloqueado o no probado)
  duplicados   // apariciones de un envío repetido, por lado (Slack, ChatGPT)
  latencia     // del proveedor (envío → respuesta en Slack) y agregada por R4Code, por separado
  alcanceSync  // completo | sin sincronización completa | n/a
  condición    // plan, región, versión de la app, plataforma, tipo de workspace
}
Entorno  { cuenta (alias), plan, región, workspace Slack (alias, plan), versión de la app oficial,
           SO, SHA de R4Code, fecha }
Bloqueos { operación requerida por P1/P2 → veredicto → efecto (bloquea | degrada | etiqueta) }
```

B deja un solo dueño por capacidad, que es la fila. Quien consume solo tiene que saber qué operación le interesa. P1 lee enviar, respuesta literal, reintento y revocación. P2 lee el veredicto y el alcance de sincronización para decidir qué habilitar ("La UI muestra lo que esa cuenta puede hacer"). La evidencia cuelga de la fila.

### Vínculo que se registra (forma que P1 heredará)

```
Vínculo D1 { cuenta: alias, dot: handle, workspace: Slack team ID, dotSlackUser: Slack user ID,
             dm: Slack channel ID, tokenRef: referencia opaca (nunca el valor) }
```

Es la tupla "cuenta, bot y conversación remota" de la fila "Enviar a un bot externo" del plan. El ensayo solo comprueba que cada campo existe y es estable después de cerrar, reiniciar y reconectar.

### Flujo del ensayo (canal recomendado en Q3)

```
ejecutor (Q4) ── chat.postMessage (token de usuario del dueño) ──▶ DM con el dot en Slack
  texto: "D1-<tramo>-<n>-<uuid8>: respondé exactamente 'eco <cid>'"      │
  registro local: cid, tramo, intento, t0, ok, ts, latencia               ▼
                                                                         dot
ejecutor ◀── conversations.history del DM (polling, filtro por cid) ─────┘
dueño: login y 2FA, conectar Slack al dot, autorizar la app de ensayo, continuar en ChatGPT,
       cerrar y volver en la app oficial, llamada de voz, revocar en ChatGPT y en Slack
```

### Fases

1. **A, sin cuenta (implementador):** crea `docs/r4code/proxy-dots.md` con la columna documentado completa, las filas solo documentales con veredicto y el resto en "pendiente de cuenta".
2. **B, con cuenta (ejecutor y dueño):** corre el guion de la spec técnica, sube la evidencia a la issue #4 y devuelve un informe con formato fijo.
3. **C (implementador):** vuelca el informe, asigna veredictos y completa los bloqueos. Las tres fases van en una sola PR.

## Decisiones tomadas

1. **Sin código de producto.** El ticket y el plan definen D1 como ensayo y P1 como conector. Lo ejecutable se reduce a llamadas HTTP a la API de Slack desde un script descartable fuera del worktree.
2. **Canales candidatos según la documentación: Slack y la UI oficial.** El resto recibe veredicto documental en la fase A:
   - API, Apps SDK, webhook y MCP entrante: "no soportado", porque no existen (02a, P2).
   - Texting: "no probado: beta Pro solo en EE. UU., Canadá y México, solo con el teléfono del dueño y sin ruta desde el servidor".
   - Shortcuts y CarPlay: "no soportado", porque abren la app y piden autenticación.
   - Teams y email propio: "no soportado: solo anunciado".
   - Compliance API: "no probado: solo Enterprise, solo export con clave de admin, no es un canal de conversación".
   - Realtime API: "no soportado para identidad", porque es genérica (ticket: "Una API genérica de voz no prueba esa identidad").
3. **Slack exige el token de usuario del dueño, no un bot de Slack.** La documentación dice "By default, your dot responds to you in Slack" y "Only a dot's owner can direct it". Un mensaje publicado por un bot de Slack no sería del dueño. El ensayo usa una app de Slack propia con token de usuario y scopes mínimos (`chat:write`, `im:read`, `im:history`, `users:read`). Si el dot no responde a mensajes enviados por API, se observa en el tramo 1 y la fila "enviar" queda "no soportado".
4. **Identidad = handle del dot + Slack user ID del dot en ese workspace.** No hay un dot ID fuera de Enterprise (02a, P1). El Slack user ID es estable dentro del workspace, y el dueño confirma visualmente que el handle coincide con el dot de su perfil de ChatGPT.
5. **El historial por Slack se etiqueta desde ya como "sin sincronización completa".** Lo dice la documentación de canales: "Slack conversations show the messages exchanged there; they don't mirror every message from other channels". El ensayo mide qué tramo se recupera con `conversations.history` y si lo dicho en ChatGPT aparece en Slack (se espera que no).
6. **La continuidad en ChatGPT se observa aparte.** El dueño abre la conversación del dot en la app oficial y registra si ve los mensajes de Slack con su cid. Después continúa en ChatGPT y el ejecutor comprueba si ese mensaje vuelve a Slack.
7. **Eventos espontáneos: se le pide al dot un recordatorio por Slack a 5 minutos y se detecta por polling.** El dot es "a proactive assistant" y Slack es un canal de salida. Para el ensayo alcanza con consultar `conversations.history`. No hace falta una app con Events API: es maquinaria de P1.
8. **Reintento incierto: mismo cid con el primer intento cortado por timeout del cliente.** `chat.postMessage` no tiene clave de idempotencia. Se comparan dos variantes: reenviar a ciegas, o consultar el historial por cid antes de reenviar (la regla "reconciliar antes de reintentar" del plan). Se cuentan mensajes y respuestas duplicadas. Un duplicado es un dato para P1, no un fallo del ensayo.
9. **La revocación se prueba en los tres lugares documentados, en orden.** Primero `auth.revoke` del token de la app de ensayo, después apagar la identidad de Slack del dot y por último desconectar la cuenta de Slack del miembro ("Turning off a dot's Slack identity doesn't remove its access through the member's connected Slack account. Check both."). Después de cada paso se envía un cid nuevo y se registra el resultado. Al final se reconecta una vez, se reintenta y el ensayo termina con todo revocado.
10. **La voz se caracteriza solo dentro de la app oficial, y la hace una persona.** El dueño llama al dot con el botón de teléfono y le pide el último cid de Slack. Así se prueba la identidad y el contexto compartido. La fila "retorno de audio a R4Code" queda "bloqueado: sin transporte documentado", salvo que Q2 habilite un puente y este se valide en la Mac. Este host no tiene micrófono, así que ninguna prueba de audio corre acá.
11. **El puente con la UI oficial, si Q2 lo habilita, se valida antes de construir nada.** Se usa un perfil nombrado y persistente del navegador de preview, dedicado al ensayo. El dueño inicia sesión a mano, con contraseña y 2FA, porque los passkeys no funcionan fuera de macOS empaquetado. Se valida en orden: que chatgpt.com cargue y no bloquee el navegador embebido, que la sesión sobreviva a un reinicio de la app, los límites que aparezcan (desafíos, rate) y, solo en la Mac, el micrófono para la llamada. No se importan cookies del navegador personal.
12. **Mensajes sintéticos con cid `D1-<tramo>-<n>-<uuid8>` y respuesta literal pedida en el texto.** Así se verifica la respuesta literal sin exponer contenido privado. Es el mismo patrón que G1.
13. **Custodia de credenciales.** El token de Slack se pide con `request_secret` y `delivery: "file"` en la máquina del ejecutor (archivo 0600) y se pasa a `curl` desde un archivo de headers, nunca por argv. Nunca aparece en el repo, la issue, capturas ni registros. Se revoca al final (Decisión 9). El registro local guarda solo cid, tramo, intento, timestamps, `ok` y latencia. Se deduce del perfil (prohibido publicar credenciales) y del plan (logs sin secretos ni contenido privado).
14. **La decisión de capacidad vive en `docs/r4code/proxy-dots.md`, hermano del documento de G1.** El plan exige "una decisión escrita de capacidad" por prototipo y el dueño habilita P1 "cuando se resuelve la condición de proveedor" en el plan. Es una decisión de diseño que condiciona P1 y P2, no una nota de investigación. `.humanlayer/` no se commitea.
15. **Pasos que requieren una persona:** login con 2FA en ChatGPT y Slack, conectar Slack al dot, aprobar el OAuth de la app de ensayo, confirmar visualmente la identidad, continuar desde la app oficial, cerrar y volver a abrir la app oficial, llamar por voz, y revocar o reconectar en la UI de ChatGPT. El agente hace los envíos y lecturas por la API de Slack, las mediciones, el registro y el volcado a la matriz.
16. **Reglas de bloqueo para P1 y P2.**
    - Si la ida y vuelta por Slack funciona, P1 es viable para dots por Slack, con la etiqueta "sin sincronización completa".
    - Si Slack falla y no hay un puente habilitado y validado, P1 queda bloqueado para dots y puede avanzar con Grok si G1 lo prueba (plan: "Para P1 alcanza con un ensayo de proveedor viable").
    - Si el historial previo no se recupera, P2 muestra "historial desde el vínculo" en lugar de bloquear.
    - Si la llamada solo existe en la app oficial, P2 no ofrece "llamar al bot".
    - Si la revocación deja acceso residual, P1 queda bloqueado hasta resolverlo (riesgo alto: conectores y tokens).
17. **Clientes.** Del lado oficial se observa en la app de escritorio, que es la superficie completa, y en el móvil si el dueño lo tiene a mano. Los clientes de R4Code no participan porque no hay UI de producto.
18. **No hay prototipo ejecutable ahora.** Todo lo que falta probar depende de una cuenta con dot, un workspace de Slack con la app de ChatGPT o una persona. Lo que la documentación ya responde entra en la fase A. El patrón de envío con `curl -H @archivo` y token 0600 ya lo probó G1 contra un eco local, y D1 lo reutiliza.

## Design Questions

Orden de dependencia: Q1 condiciona todo; Q2 condiciona Q3; Q3 condiciona Q4.

### Q1 · Qué cuenta de ChatGPT y qué dot se usan, y quién autoriza

El ticket dice "un dot de la cuenta real" en el título y "cuenta de ensayo" en el cuerpo. El perfil prohíbe consumir cuentas personales sin autorización para el ensayo. Cada cuenta tiene un solo dot. Los dots están disponibles en Pro y en despliegue gradual en Plus.

- **A. Cuenta real del dueño, con su dot existente y autorización explícita limitada al ensayo (Recommended).** El dueño autoriza por escrito en la issue #4: qué dot, qué canales y el tope de mensajes (~30). Solo se usan mensajes sintéticos. Trade-off: no cuesta nada y prueba un dot que ya existe, como pide el ticket. A cambio, el dot recibe mensajes de prueba en su memoria compartida y la revocación toca la configuración real de Slack del dueño. Es la misma elección que el dueño hizo en G1.
- **B. Cuenta de ensayo nueva.** Plus si ya tiene dots habilitados, Pro (USD 200 por mes) si no. Trade-off: aísla la memoria y los conectores del dueño, pero tiene costo, puede no tener dots en Plus y el dot no es "existente".
- **C. Sin cuenta.** Se cierra con la columna documentado y el resto queda "pendiente de cuenta". Trade-off: costo cero, pero P1 queda bloqueado para dots y P2 sin su ensayo.

### Q2 · Hasta dónde se automatiza la lectura de respuestas del dot (términos de uso)

Los ToU de OpenAI prohíben extraer Output de forma automática o programática. Cualquier proxy, incluido P1, lee respuestas del dot de forma programática. Ninguna prueba resuelve esto: es una decisión de riesgo de cuenta y de producto. Lo que sigue es una lectura de los términos, no asesoramiento legal.

- **A. Solo canales oficiales: Slack leído con la API de Slack del lado del usuario. No se automatiza chatgpt.com (Recommended).** Slack es un canal que OpenAI ofrece y la respuesta queda en el workspace del usuario, bajo los términos de Slack. Trade-off: es el menor riesgo frente a los ToU y aun así prueba la ida y vuelta. Pero la llamada y el historial completo quedan "bloqueados" y P1 hereda la misma lectura de los términos.
- **B. Además, un puente automatizado de la UI oficial en un perfil de preview dedicado, solo en una cuenta de ensayo.** Trade-off: es el único camino hacia el historial completo y, en la Mac, hacia el audio. A cambio, es justo lo que los ToU apuntan: hay riesgo de suspensión de la cuenta, es frágil ante cambios de la UI y exige Q1 = B.
- **C. Nada automatizado: el dueño ejecuta el guion a mano y el agente solo registra.** Trade-off: cero riesgo de términos. Pero "enviar desde R4Code" queda sin probar y P1 para dots queda bloqueado por decisión.

### Q3 · Qué canal se prueba primero y en qué workspace de Slack

Instalar la app de ChatGPT en Slack puede requerir ser admin del workspace. El token de usuario de la app de ensayo ve los DMs del dueño en ese workspace.

- **A. Slack en un workspace de ensayo nuevo (plan gratuito) del que el dueño es admin, con una app "R4Code ensayo D1" de scopes mínimos (Recommended).** Trade-off: unos 10 minutos de preparación del dueño. A cambio, el token no puede leer ninguna conversación real, la revocación no afecta el trabajo del dueño y la app se borra al final. Si el plan gratuito no admite la app de ChatGPT, la fila "vincular" lo registra y se pasa a B.
- **B. Slack en un workspace existente del dueño.** Trade-off: menos preparación, pero el token con `im:history` puede leer los demás DMs del dueño y quizás haga falta aprobación de otro admin.
- **C. Puente con la UI oficial primero (solo si Q2 = B).** Trade-off: cubre continuidad e historial completos de entrada, pero suma el mayor riesgo y la mayor fragilidad antes de saber si existe un canal oficial viable.

### Q4 · Quién ejecuta el ensayo y dónde corre

El agente de este host no puede hacer 2FA, usar la app oficial, cerrar y abrir la app ni hablar. G1 delegó en una sesión de T3 en la Mac del dueño (entorno vinculado "MacBook Air de Ramiro"). Hay que confirmar que ese entorno siga disponible.

- **A. Una sesión de T3 delegada en la Mac del dueño hace los envíos y lecturas de Slack y las mediciones. El dueño hace los pasos humanos de la Decisión 15 ahí mismo (Recommended).** Trade-off: el token y la cuenta no pasan por este host compartido, el dueño responde las preguntas en el momento y las latencias se miden de forma consistente. Exige que el dueño esté presente unos 45 minutos.
- **B. El agente de este host hace las llamadas a la API de Slack con el token guardado acá. El dueño hace los pasos humanos por su cuenta y reporta.** Trade-off: no depende del entorno de la Mac, pero el token queda en un host que comparten varios agentes y la coordinación es asíncrona (cerrar y volver o revocar con tiempos imprecisos).
- **C. El dueño ejecuta todo a mano con el guion.** Trade-off: sin delegación ni custodia remota, pero no prueba "enviar desde R4Code" y las latencias se miden a ojo.

## Resolved Design Questions

(vacío)

## Patterns to follow

**Vínculo a bot externo (actual, `docs/r4code/plan.md`, tabla "Operación propuesta")**

```
Enviar a un bot externo | Credencial con referencia opaca por cuenta. Mapear cuenta, bot y conversación
remota a un vínculo local privado. La bandeja de salida conserva el ID local y la confirmación remota.
Tras un envío de resultado incierto se reconcilia antes de reintentar.
```

Propuesto: la tupla "Vínculo D1" de arriba es esa misma triple (cuenta, dot, DM) con `tokenRef` opaca. El tramo de reintento (Decisión 8) mide exactamente "reconciliar antes de reintentar".

**Envío con credencial fuera de argv (propuesto por G1 y probado contra un eco local)**

```
printf 'Authorization: Bearer %s\n' "$(cat "$TOKEN_FILE")" > "$HDR"; chmod 600 "$HDR"
curl --max-time 8 -sS -H @"$HDR" -H 'Content-Type: application/json' \
  -d "{\"channel\":\"$DM\",\"text\":\"$CID: respondé exactamente 'eco $CID'\"}" \
  -w '%{http_code} %{time_total}\n' https://slack.com/api/chat.postMessage; rm -f "$HDR"
```

**Credencial (actual, `request_secret` con `delivery: "file"`)**: el valor va a un archivo 0600 en un directorio 0700 y la sesión lo lee por ruta sin imprimirlo (`apps/server/src/secrets/SecretRequests.ts`).

**Fila de la matriz (propuesto, mismo esquema que G1)**

| Operación        | Transporte | Documentado                                                                                 | Observado           | Veredicto           | Duplicados | Lat. proveedor | Lat. R4Code | Alcance sync                | Condición       |
| ---------------- | ---------- | ------------------------------------------------------------------------------------------- | ------------------- | ------------------- | ---------- | -------------- | ----------- | --------------------------- | --------------- |
| Historial previo | slack-api  | "Slack conversations show the messages exchanged there; they don't mirror…" (dots/channels) | pendiente de cuenta | pendiente de cuenta | —          | —              | —           | sin sincronización completa | workspace alias |
| Enviar           | api        | sin documentación: no existe API para escribirle a un dot                                   | n/a                 | no soportado        | —          | —              | —           | n/a                         | —               |
| Retorno de audio | ui-oficial | voz solo con el botón de teléfono dentro de la app (dots/channels)                          | pendiente de cuenta | pendiente de cuenta | —          | —              | —           | n/a                         | app y versión   |

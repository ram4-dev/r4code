---
task: issue-3-g1-grok-bot-proxy
type: spec-funcional
fuente: ticket.md (cuatro casillas), docs/r4code/plan.md §G1 y D1, 03-design-discussion-grok-bot-proxy.md (Q1–Q6 resueltas)
---

# Spec funcional · G1 · Ensayo de proxy con un Grok Bot de la cuenta real

## Qué cambia para quien lo usa

Nada en el producto. G1 entrega una decisión escrita de capacidad: `docs/r4code/proxy-grok-bot.md`. Ahí P1 y P2 leen qué puede hacer R4Code con un Grok Bot de la cuenta real, con qué transporte, con qué duplicados y latencia, y qué parte de la conversación queda sincronizada. El ensayo lo ejecuta una sesión de T3 en la Mac del dueño, con el dueño a mano para los pasos humanos.

Vocabulario de veredicto: `soportado | parcial | no soportado | bloqueado | no probado | pendiente de cuenta`. `bloqueado` y `no probado` llevan siempre un motivo.

Sin UI: los anchos de pantalla no aplican.

## Criterios de aceptación

### Documento de capacidad (ticket, casilla 4)

**CA1 · Documento fase A.** Dado el repo sin matriz de capacidades, cuando se agrega `docs/r4code/proxy-grok-bot.md`, entonces tiene la matriz con las columnas de la spec técnica §2, una fila por cada operación obligatoria, la columna "documentado" completa con cita o "sin documentación", las filas sin observar en "pendiente de cuenta", las secciones Entorno, Qué bloquea P1/P2 y un guion resumido de no más de 15 líneas. La sección G1 de `docs/r4code/plan.md` lo enlaza.

**CA2 · Documento final.** Dado el informe de la sesión de la Mac, cuando se vuelca en el documento, entonces ninguna fila obligatoria queda en "pendiente de cuenta", cada fila tiene veredicto, IDs de correlación o motivo, duplicados, latencia y alcance de sincronización, la sección Entorno está completa (alias de cuenta, plan, versión de la app, macOS, entorno R4Code y versión, fecha) y cada operación que P1 o P2 necesitan dice si bloquea, degrada o solo etiqueta.

**CA3 · Canal sin sincronización completa.** Dado un transporte donde R4Code no recibe todos los mensajes de la conversación oficial (mensajes del dueño en la app, historial previo o eco), cuando se escribe su fila, entonces la columna "alcance sync" dice "sin sincronización completa".

### Vincular e identidad (ticket, casilla 1)

**CA4 · Bot elegido y autorizado.** Dado que la sesión de la Mac arranca, cuando le pregunta al dueño, entonces queda registrado qué bot existente eligió, si es el primario, su ID del Share link y la autorización explícita para la rutina G1, la concesión MCP y el tope de 30 runs. Sin autorización la sesión no envía nada y devuelve "bloqueado: sin autorización".

**CA5 · Identidad confirmada.** Dado el bot elegido con la rutina G1 y la concesión MCP, cuando llegan los primeros retornos, entonces la fila identidad registra que la rutina pertenece a ese bot (panel del bot) y que el mensaje de retorno se autodeclara con el mismo nombre. También registra con qué nombre aparece el cliente en Settings → Sharing & access, y anota que el MCP autentica la cuenta y no el bot.

### Ida y vuelta, continuación, cierre (ticket, casilla 2)

**CA6 · Envío y respuesta literal.** Dado el webhook de la rutina, cuando la sesión envía tres mensajes con ID de correlación distintos, entonces por cada uno quedan el status HTTP, la latencia del POST y si el chat oficial muestra exactamente `eco <cid>`. Si el texto difiere, se registra la diferencia y la fila queda "parcial".

**CA7 · Retorno a R4Code.** Dado el mismo envío, cuando el bot llama `t3_thread_send`, entonces el thread "G1 retorno" muestra `eco <cid> · bot <nombre>` y se registra la latencia del proveedor (`createdAt` del mensaje menos `t0` del POST). Si no llega en 5 minutos, la fila retorno queda "no soportado" con el motivo que muestre el bot, y P1 queda bloqueado para Grok Bot.

**CA8 · Continuar desde la app y eco del mensaje externo.** Dado el chat oficial con los ecos, cuando el dueño escribe en la app un mensaje con ID de correlación, entonces se registra si el bot contesta en la app, si ese mensaje o la respuesta aparecen en "G1 retorno" sin que nadie lo pida (eco) y si aparecen cuando el dueño se lo pide al bot de forma explícita. También se registra si los runs de la rutina caen en la misma conversación que el chat o en una aparte.

**CA9 · Cerrar y volver.** Dado que el dueño cerró la app oficial (y el cliente R4Code, si cerrarlo no detiene la sesión), cuando la sesión envía un mensaje y el dueño reabre la app a los 3 minutos o más, entonces se registra si el POST fue aceptado, si la rutina corrió con la app cerrada, si el retorno llegó antes de reabrir y qué muestra la app al volver (mensaje presente, orden, duplicados). Si no se pudo cerrar el cliente R4Code, el motivo queda anotado.

**CA10 · Historial previo.** Dado que no hay API de historial, cuando la sesión pide en un envío que el bot devuelva el `cid` del último mensaje G1 que ve en su conversación, entonces se registra qué devolvió. La fila historial dice "R4Code no lee historial: sin API" y agrega, aparte, si el bot ve el contexto previo.

**CA11 · Eventos espontáneos.** Dado el ensayo completo, cuando termina la ventana de observación (desde el primer envío hasta 10 minutos después del último), entonces quedan contados los mensajes del bot que nadie pidió, tanto en la app como en "G1 retorno", junto con si el bot es el primario. Cero se registra como cero, no como vacío.

**CA12 · Reintento incierto.** Dado un primer envío cortado por timeout del cliente (resultado incierto), cuando la sesión repite el mismo `cid`, entonces quedan contados por separado los runs en el registro de la rutina, los `eco <cid>` en el chat oficial y los mensajes con ese `cid` en "G1 retorno", junto con si `clientRequestId` evitó el duplicado del lado de R4Code.

**CA13 · Revocación y reintento tras revocación.** Dado que se terminaron los demás tramos, cuando el dueño borra la rutina y la sesión vuelve a enviar a la URL vieja, entonces se registra el status y que no hubo run ni eco. Cuando el dueño revoca la concesión en Settings → Sharing & access y le pide al bot un retorno, entonces se registra el error que informa el bot y que "G1 retorno" no recibe nada.

**CA14 · Estado final sin puertas abiertas.** Dado el fin del ensayo, cuando la sesión cierra, entonces la rutina G1 está borrada, la concesión MCP revocada, el túnel de T3 Connect apagado si se encendió para el ensayo, los archivos de clave, URL y headers borrados, y el proyecto "G1 ensayo Grok Bot" archivado o borrado según elija el dueño.

### DM y voz (ticket, casilla 3; plan G1)

**CA15 · DM oficial.** Dado que el dueño tiene Slack o X Chat conectados al bot, cuando escribe un DM con ID de correlación, entonces se registra dónde aparece la respuesta (canal o app), la latencia aproximada y si algo llega a R4Code. El email entra solo si el dueño autoriza un remitente. Sin canal conectado, la fila queda "no probado: sin canal oficial conectado".

**CA16 · Voz con el bot real.** Dado el voice chat de la app con el bot elegido, cuando el dueño le pide decir `eco <cid>`, entonces se registra si responde con su identidad, en qué superficie y versión, y si algún audio o transcripción sale de la app o llega a R4Code. La fila "retorno de audio" lleva su propio veredicto. "Puente UI oficial" queda "bloqueado: sin soporte documentado" y "llamada telefónica" queda "no probado: fuera de alcance por decisión del dueño".

### Límites, secretos y evidencia

**CA17 · Presupuesto y límites.** Dado el tope de 30 runs, cuando termina el ensayo, entonces el informe dice cuántos runs se usaron. Si apareció `Automation run rate limit exceeded`, la sesión se detuvo en ese momento y la fila límites lo registra.

**CA18 · Ningún secreto expuesto.** Dado cualquier artefacto del ensayo (diff del repo, comentarios de la issue, capturas, registro local, informe), cuando se revisa, entonces no aparece ninguna clave de rutina, URL de webhook, token ni ruta de archivo de secreto. Ninguna captura muestra el panel de la rutina con la clave visible.

**CA19 · Evidencia en la issue.** Dado el ensayo terminado, cuando se revisa la issue #3, entonces tiene un comentario con el entorno, el registro de envíos (sin secretos), la tabla de observaciones y las capturas E1–E9 de la spec técnica §4.6. Lo que no se pudo capturar figura con su motivo.

## Cierre documental (Q7)

El dueño cerró G1 sin ensayo con la cuenta (03, Q7). Así se cumple cada CA al cierre. "bloqueado" abrevia `bloqueado: requiere pasos del dueño en la app oficial`.

| CA   | Estado al cierre                                                                                                                                                 |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CA1  | Cumplido.                                                                                                                                                        |
| CA2  | Cumplido con veredictos documentales. Ninguna fila queda en "pendiente de cuenta". El plan de la cuenta figura como no informado.                                |
| CA3  | Cumplido. "continuar", "eco" e "historial previo" dicen "sin sincronización completa" porque R4Code no tiene API de lectura.                                     |
| CA4  | Cumplido. Bot primario "Grok bot", ID del Share link y autorización registrados (07, T2).                                                                        |
| CA5  | Identidad MCP `parcial` por documentación. Identidad webhook bloqueado: sin rutina.                                                                              |
| CA6  | bloqueado: sin rutina, 0 envíos.                                                                                                                                 |
| CA7  | bloqueado: sin concesión MCP. P1 queda bloqueado para Grok Bot.                                                                                                  |
| CA8  | bloqueado.                                                                                                                                                       |
| CA9  | bloqueado.                                                                                                                                                       |
| CA10 | `no soportado: R4Code no lee historial, sin API`. Si el bot ve el contexto previo queda sin observar.                                                            |
| CA11 | bloqueado: sin ventana de observación.                                                                                                                           |
| CA12 | bloqueado: sin rutina.                                                                                                                                           |
| CA13 | Webhook `parcial` por documentación (solo se revoca borrando la rutina). MCP bloqueado: no hubo concesión.                                                       |
| CA14 | Cumplido. Sin rutina, sin concesión, sin archivos de secreto. Túnel n.a. (ya estaba encendido). Proyecto archivado. Queda la carpeta vacía `~/r4code-g1-ensayo`. |
| CA15 | `bloqueado: requiere pasos del dueño en Slack o X Chat`. El dueño descartó un DM por X Chat manejado por un agente.                                              |
| CA16 | "voz en app" bloqueado. "retorno de audio" `no soportado` por documentación. Filas fijas de puente y teléfono presentes.                                         |
| CA17 | Cumplido. 0 de 30 runs.                                                                                                                                          |
| CA18 | Patrón de secretos sobre `git diff main...HEAD`, el árbol de trabajo y los comentarios de la issue.                                                              |
| CA19 | Reemplazado. Sin ensayo no hay evidencia E1–E9. El motivo queda en 03 Q7 y en la línea de estado del documento de capacidad.                                     |

## Errores y estados vacíos

- Sin autorización del dueño, o sin bot elegido: la sesión no envía y devuelve "bloqueado: sin autorización" (CA4). Las filas quedan en "pendiente de cuenta" y la issue no cierra.
- La cuenta no ofrece rutinas con webhook: las filas de webhook quedan "no soportado en esta cuenta" con el plan anotado. El retorno se prueba igual desde el chat (CA8).
- El dueño no acepta encender el túnel que pide el asistente MCP: retorno "bloqueado: sin dirección pública por decisión del dueño". P1 queda bloqueado por la regla de bloqueo.
- POST con status distinto de 200 o error de red: se registra tal cual y no se reintenta salvo en el tramo de reintento.
- Límite de uso o tope de 30 runs: la sesión se detiene, salta al tramo de revocación y cierre (CA13, CA14) y marca el resto "no probado: tope de uso".
- Cero espontáneos, cero duplicados o retorno vacío: se registran como `0` o "no llegó", nunca como celda vacía.

## Qué queda afuera

Conector, servicio, contrato, migración o UI de producto (P1). Gateway local no oficial. Automatizar la app oficial. Llamadas telefónicas. API de voz genérica. dots (D1). Tests permanentes. Cuentas o suscripciones nuevas. Cualquier tramo con la cuenta desde el host OVH.

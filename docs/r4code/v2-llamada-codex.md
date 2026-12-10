# V2 · Llamada nativa de Codex desde un thread

**Estado:** plano de control y UI web/desktop probados de punta a punta contra Codex 0.174.0 y un par WebRTC de prueba en lugar de OpenAI. Audio real, micrófono real y cuenta con voz quedan `pendiente del dueño` (ver [V1](./v1-codex-realtime.md), filas 12 a 19).

## Cómo viaja una llamada

```mermaid
sequenceDiagram
  participant B as Navegador / desktop
  participant S as Servidor R4Code
  participant C as codex app-server
  participant O as OpenAI realtime
  B->>S: threadCall.start(threadId, oferta SDP)
  S->>C: thread/realtime/start (webrtc, audio)
  C->>O: oferta
  O-->>C: respuesta SDP
  C-->>S: thread/realtime/sdp
  S-->>B: respuesta SDP
  B-->>O: audio y canal oai-events (directo)
  B->>S: threadCall.watch (vivo / terminada)
  B->>S: threadCall.hangup
  S->>C: thread/realtime/stop
```

El servidor sólo lleva la negociación y el ciclo de vida. El audio va directo entre el cliente y el proveedor, así que nunca toca el servidor ni sus logs.

## Decisiones que no se ven en el código

- **Una llamada por thread**, atada a la sesión nativa del thread: la voz conoce la conversación y el thread sigue escribible al colgar. Si la sesión se descargó (reinicio del servidor o inactividad), la llamada la reabre igual que un turno nuevo. Mientras hay una llamada, la sesión y el thread no se descargan por inactividad. La llamada no cuenta como trabajo en segundo plano: no bloquea ni deja abierto un turno, y un cambio que pide alguien (modelo, worktree, contexto nuevo, otro proveedor) puede reiniciar la sesión y cortar la llamada.
- **El SDP no se recorta.** Chrome rechaza una descripción que no termina en CRLF; un `TrimmedNonEmptyString` en el contrato rompía todas las llamadas.
- **Interrumpir no es detener.** "Interrumpir la respuesta" manda `response.cancel` y `output_audio_buffer.clear` por el canal de datos: calla la voz y no corta el turno de texto. Detener al agente sigue siendo **Stop** en el composer. Colgar manda un único `thread/realtime/stop` con `flushTranscriptTailOnSessionEnd: false`, para que la frase a medias no llegue al agente como segunda instrucción.
- **Miembros:** las tres RPC exigen el permiso de operar el proyecto del thread. Un viewer recibe "Sin acceso"; la llamada de un miembro termina con `access-revoked` en cuanto pierde el proyecto. Quién llama sale de la sesión, nunca del payload. El cliente no conoce el rol por proyecto, así que el viewer ve el botón y el servidor lo rechaza.
- **Reconexión:** la llamada sobrevive 20 s sin ningún cliente siguiéndola; después termina como `disconnected`.
- **Móvil** no ofrece el botón: React Native no tiene transporte WebRTC en la app hoy.

## Política de transcripción

R4Code no persiste audio ni transcripciones de llamadas. El log nativo del proveedor descarta todo `thread/realtime/*` salvo `started`, `error`, `closed` y el `stop` saliente: ni SDP (lleva direcciones de red del cliente), ni deltas de audio, ni transcripción. Antes de guardar una transcripción en el thread hace falta decidir, como mínimo, quién la ve (miembros incluidos), si es opt-in por llamada, cuánto dura y cómo se borra; ese cambio actualiza esta sección primero.

Lo que Codex guarde por su cuenta en su propio historial (fila 18 de V1) queda fuera de R4Code y sigue pendiente del dueño.

## Pendiente conocido

Cuando la voz delega una tarea, Codex arranca un turno nativo que R4Code todavía no ingiere en el thread (fila 15 de V1). Hasta probarlo con cuenta real, una tarea pedida por voz puede correr sin verse en la UI.

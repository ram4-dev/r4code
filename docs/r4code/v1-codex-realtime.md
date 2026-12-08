# V1 · Decisión de capacidad: voz realtime de Codex

**Estado:** plano de control probado sin credenciales. La llamada real queda `pendiente del dueño`: cada fila pendiente indica el campo del reporte que la completa. El reporte se publica en la [issue #2](https://github.com/ram4-dev/r4code/issues/2). Las filas probadas manejan `codex app-server` 0.174.0 por stdio, con el entorno sin credenciales de la tabla siguiente.

## Entorno

| Dónde                      | Codex                                                                     | Navegador                                   | Modo                                                                             |
| -------------------------- | ------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------- |
| Servidor de agentes, Linux | `codex-cli 0.174.0`                                                       | Chromium 1248 headless con micrófono falso  | `--mock ok` / `--mock denied`, `CODEX_HOME` temporal vacío, sin `OPENAI_API_KEY` |
| Mac del dueño              | pendiente del dueño (`environment.codexVersion`, `environment.userAgent`) | pendiente del dueño (`environment.browser`) | live, micrófono y parlantes reales; SO en `environment.os`                       |

## Autorización

El dueño del fork autorizó por escrito el 2026-12-06 usar su cuenta personal de Codex solo para este ensayo. La corrida usa un `CODEX_HOME` dedicado, nunca el habitual, y termina con `codex logout`. Ese directorio queda en la Mac, sin adjuntarlo ni commitearlo. Ningún agente corre el modo autenticado. El reporte guarda sólo el tipo de auth y el plan, sin email, workspace, ids, rutas, SDP, audio ni transcripciones.

## Matriz

| #   | Capacidad                                                                           | Transporte | Cuenta   | Estado                                | Evidencia o campo que lo llena                                                                                                                                                                                                                          |
| --- | ----------------------------------------------------------------------------------- | ---------- | -------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `initialize` sin `experimentalApi` rechaza `thread/realtime/*` (`-32600`)           | —          | ninguna  | probado                               | sin la capacidad, `start`, `stop` y `listVoices` responden `-32600 … requires experimentalApi capability`                                                                                                                                               |
| 2   | `start` responde `{}` siempre; el resultado llega por notificación                  | ambos      | ninguna  | probado                               | responde `{}` aun cuando falla; después llegan `started` + `sdp` o `realtime/error`                                                                                                                                                                     |
| 3   | Thread inexistente: `-32600 thread not found` síncrono                              | —          | ninguna  | probado                               | `start` con un `threadId` que no existe responde `-32600 "thread not found: <id>"`                                                                                                                                                                      |
| 4   | Websocket sin API key: `requires API key auth`, sin tocar red                       | websocket  | ninguna  | probado, `blocked`                    | `start` con y sin `transport: websocket` da `realtime/error "realtime conversation requires API key auth"`; `--mock ok` lo registra                                                                                                                     |
| 5   | Websocket con la cuenta del dueño                                                   | websocket  | personal | pendiente del dueño                   | `attempts[websocket].outcome/message`                                                                                                                                                                                                                   |
| 6   | `POST /realtime/calls` sin auth: `401` de `api.openai.com`                          | webrtc     | ninguna  | probado                               | el app-server envía `POST /v1/realtime/calls?intent=quicksilver&architecture=avas` con `sdp` y `session` multipart; llega `realtime/error` con `401 … You didn't provide an API key` y ningún `closed`                                                  |
| 7   | `POST /realtime/calls` (SDP) con la cuenta del dueño                                | webrtc     | personal | pendiente del dueño                   | `attempts[webrtc].outcome/startToSdpMs/message`, `account`                                                                                                                                                                                              |
| 8   | Sideband contra mock: `stop` → `ended`/`requested`; sin conexión → `failed`/`error` | webrtc     | ninguna  | probado                               | `--mock ok`: `stop` da `realtimeSessionClosed{outcome:"ended"}` y `closed{reason:"requested"}`. Con un mock que rechaza el sideband llegan `realtime/error`, `outcome:"failed"` y `closed{reason:"error"}`. La caída a mitad de llamada no está probada |
| 9   | Sideband real                                                                       | webrtc     | personal | pendiente del dueño                   | `attempts[webrtc].sessionOutcome/closedReason`                                                                                                                                                                                                          |
| 10  | Versión: `v2` rechazada en webrtc, default `v1`                                     | webrtc     | ninguna  | probado                               | `version: "v2"` da `realtime/error "AVAS realtime calls require realtime v1 or v3"`; el default emite `started{version:"v1"}`; `negotiatedVersion`                                                                                                      |
| 11  | Oferta de Chromium: una `m=audio`, opus/48000                                       | webrtc     | ninguna  | probado headless                      | Chromium con dispositivos falsos ofrece opus/48000 y el app-server la reenvía intacta al mock; `addTrack` más una transceiver `recvonly` producía dos `m=audio`; `offerAudioSections`                                                                   |
| 12  | Media bidireccional real                                                            | webrtc     | personal | pendiente del dueño                   | `verdicts.speak`                                                                                                                                                                                                                                        |
| 13  | Fin de habla → primer audio                                                         | webrtc     | personal | pendiente del dueño                   | `measurements.endOfSpeechSummary`                                                                                                                                                                                                                       |
| 14  | Interrupción → silencio                                                             | webrtc     | personal | pendiente del dueño                   | `measurements.bargeInSummary`                                                                                                                                                                                                                           |
| 15  | Tarea con herramienta durante la llamada                                            | webrtc     | personal | pendiente del dueño                   | `continuity.toolTurnDuringCall/toolItemTypes`                                                                                                                                                                                                           |
| 16  | Colgar                                                                              | webrtc     | personal | mock `pass`; real pendiente del dueño | `verdicts.hangup`                                                                                                                                                                                                                                       |
| 17  | Seguir escribiendo en el mismo thread                                               | —          | personal | pendiente del dueño                   | `continuity.textTurnAfterHangup`                                                                                                                                                                                                                        |
| 18  | Ítems de transcripción persistidos en el thread                                     | —          | personal | pendiente del dueño                   | `continuity.transcriptItemsInThread/threadItemTypes`                                                                                                                                                                                                    |
| 19  | Plan de la cuenta que habilita la voz                                               | —          | personal | pendiente del dueño                   | `account.planType` + `verdicts.negotiate`                                                                                                                                                                                                               |

## Veredicto por operación

| Operación       | Mock               | Llamada real                                                                  |
| --------------- | ------------------ | ----------------------------------------------------------------------------- |
| `negotiate`     | `pass` (solo mock) | pendiente del dueño (`verdicts.negotiate`)                                    |
| `speak`         | —                  | pendiente del dueño (`verdicts.speak`, n/mediana/p95 de `endOfSpeechSummary`) |
| `interrupt`     | —                  | pendiente del dueño (`verdicts.interrupt`, n/mediana/p95 de `bargeInSummary`) |
| `tool-task`     | —                  | pendiente del dueño (`verdicts["tool-task"]`)                                 |
| `hangup`        | `pass` (solo mock) | pendiente del dueño (`verdicts.hangup`)                                       |
| `continue-text` | —                  | pendiente del dueño (`verdicts["continue-text"]`)                             |

Si la negociación falla por acceso, se registra por cuenta y versión: `account.authMode`, `account.planType`, `environment.codexVersion` y el `message` saneado del intento.

## Qué bloquea V2

| Si falla                                            | Bloquea                                                | Salida                                                                                                    |
| --------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `negotiate` por acceso (403/401, plan)              | V2 completo para cuentas ChatGPT; V3 hereda el bloqueo | el dueño decide entre una corrida con API key (otro costo) o esperar otra versión de Codex; V2 no arranca |
| `negotiate` con acceso aceptado (sideband, timeout) | V2 completo                                            | reportar upstream y repetir con la siguiente versión fijada                                               |
| `speak`                                             | V2 completo                                            | —                                                                                                         |
| `interrupt`                                         | el criterio «interrumpir» de V2                        | V2 sin barge-in sólo con decisión de producto del dueño                                                   |
| `tool-task`                                         | «llamar mientras corre el trabajo» (V2/V3)             | V2 solo voz, con decisión de producto del dueño                                                           |
| `hangup`                                            | V2 completo (puerta de un solo sentido)                | —                                                                                                         |
| `continue-text`                                     | V2 completo (el thread tiene que seguir)               | —                                                                                                         |
| latencias altas                                     | no bloquean                                            | fijan el presupuesto inicial de V2                                                                        |
| `transcriptItemsInThread: true`                     | mostrar o persistir transcripciones en V2              | política de transcripción antes de V2                                                                     |

## Reglas de protocolo para V2

- `initialize` envía `experimentalApi: true`.
- La respuesta de `thread/realtime/start` no confirma nada: esperar `started` + `sdp`, o `error`.
- Cuando `/realtime/calls` rechaza la llamada, 0.174.0 envía `thread/realtime/error` y ningún `thread/realtime/closed`. Para el cliente, `error` es terminal; un `closed` posterior sólo aparece si el cliente llama a `stop` (`reason: "requested"`).
- Si el sideband no conecta, llegan `error`, `realtimeSessionClosed{outcome:"failed"}` y `closed{reason:"error"}`. Qué llega si cae a mitad de llamada no está probado.
- Websocket exige API key. Con una cuenta ChatGPT el camino es webrtc.
- Webrtc negocia `v1` por defecto y rechaza `v2`.
- La página usa una sola transceiver `sendrecv`: `addTrack(mic)` sin otra transceiver de recepción.
- `outputAudio/delta` y `transcript/*` quedan fuera del log durable.
- El `CODEX_HOME` de un ensayo nunca es el del usuario.

## Cómo repetir

El probe vive en [`realtime-probe/main.ts`](../../packages/effect-codex-app-server/test/examples/realtime-probe/main.ts) y corre con `vp run probe:realtime` desde `packages/effect-codex-app-server`. V2 repite la corrida del dueño para comparar p95.

## Corrida del dueño

En la Mac, con Chrome, parlantes (no auriculares) y un checkout de la rama con `pnpm install` hecho.

```sh
# 1. Codex fijado en un prefijo propio
mkdir -p ~/r4code-v1/codex-home
npm install --prefix ~/r4code-v1/codex @openai/codex@0.174.0
~/r4code-v1/codex/node_modules/.bin/codex --version          # codex-cli 0.174.0

# 2. Login en el CODEX_HOME del ensayo (nunca ~/.codex)
CODEX_HOME=~/r4code-v1/codex-home ~/r4code-v1/codex/node_modules/.bin/codex login

# 3. Probe
cd <checkout>/packages/effect-codex-app-server
pnpm exec vp run probe:realtime --codex-home ~/r4code-v1/codex-home \
  --codex-bin ~/r4code-v1/codex/node_modules/.bin/codex --out ~/r4code-v1/report.json
```

4. Abrir en Chrome la URL `http://127.0.0.1:<puerto>/` que imprime el probe y permitir el micrófono.
5. Con «Siguiente ronda»: 5 `ask` (pregunta corta, esperar la respuesta completa), 3 `barge-in` (pedir algo largo, p. ej. «contame en detalle la historia de Unix», y hablar encima apenas empiece) y 1 `tool-task` («listá los archivos de esta carpeta», esperar la respuesta). Después, «Colgar».
6. Esperar «Reporte escrito» en la página y el resumen en la terminal. Si la negociación falla, seguir igual con 7–9: es un resultado válido.
7. Revisar el reporte. Este comando no debe imprimir nada:
   `grep -nE 'v=0|a=fingerprint|a=candidate|sk-|Bearer|eyJ|@|/Users/' ~/r4code-v1/report.json`
8. Publicar en la issue #2:
   `{ printf '```json\n'; cat ~/r4code-v1/report.json; printf '\n```\n'; } | gh issue comment 2 --repo ram4-dev/r4code --body-file -`
9. Limpiar: `CODEX_HOME=~/r4code-v1/codex-home ~/r4code-v1/codex/node_modules/.bin/codex logout`. Conservar `~/r4code-v1/codex-home` en la Mac, sin adjuntarlo ni commitearlo.

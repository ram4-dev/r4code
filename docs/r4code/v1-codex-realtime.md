# V1 · Decisión de capacidad: voz realtime de Codex

**Estado:** plano de control probado sin credenciales. La llamada real queda `pendiente del dueño`: cada fila pendiente indica el campo del reporte que la completa. El reporte se publica en la [issue #2](https://github.com/ram4-dev/r4code/issues/2). Las decisiones numeradas citan la [discusión de diseño][diseño].

## Entorno

| Dónde                      | Codex                                                                     | Navegador                                   | Modo                                                                             |
| -------------------------- | ------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------- |
| Servidor de agentes, Linux | `codex-cli 0.174.0`                                                       | Chromium 1248 headless con micrófono falso  | `--mock ok` / `--mock denied`, `CODEX_HOME` temporal vacío, sin `OPENAI_API_KEY` |
| Mac del dueño              | pendiente del dueño (`environment.codexVersion`, `environment.userAgent`) | pendiente del dueño (`environment.browser`) | live, micrófono y parlantes reales; SO en `environment.os`                       |

## Autorización

El dueño del fork autorizó por escrito el 2026-12-06 usar su cuenta personal de Codex solo para este ensayo. La corrida usa un `CODEX_HOME` dedicado, nunca el habitual, y termina con `codex logout`. Ese directorio queda en la Mac, sin adjuntarlo ni commitearlo. Ningún agente corre el modo autenticado. El reporte guarda sólo el tipo de auth y el plan, sin email, workspace, ids, rutas, SDP, audio ni transcripciones.

## Matriz

| #   | Capacidad                                                                    | Transporte | Cuenta   | Estado                                | Evidencia o campo que lo llena                             |
| --- | ---------------------------------------------------------------------------- | ---------- | -------- | ------------------------------------- | ---------------------------------------------------------- |
| 1   | `initialize` sin `experimentalApi` rechaza `thread/realtime/*` (`-32600`)    | —          | ninguna  | probado                               | prototipo, decisión 1                                      |
| 2   | `start` responde `{}` siempre; el resultado llega por notificación           | ambos      | ninguna  | probado                               | decisión 2                                                 |
| 3   | Thread inexistente: `-32600 thread not found` síncrono                       | —          | ninguna  | probado                               | decisión 2                                                 |
| 4   | Websocket sin API key: `requires API key auth`, sin tocar red                | websocket  | ninguna  | probado, `blocked`                    | decisión 3; `--mock ok` (CA-3)                             |
| 5   | Websocket con la cuenta del dueño                                            | websocket  | personal | pendiente del dueño                   | `attempts[websocket].outcome/message`                      |
| 6   | `POST /realtime/calls` sin auth: `401` de `api.openai.com`                   | webrtc     | ninguna  | probado                               | decisión 4                                                 |
| 7   | `POST /realtime/calls` (SDP) con la cuenta del dueño                         | webrtc     | personal | pendiente del dueño                   | `attempts[webrtc].outcome/startToSdpMs/message`, `account` |
| 8   | Sideband contra mock: `stop` → `ended`/`requested`; caída → `failed`/`error` | webrtc     | ninguna  | probado                               | decisión 5; `--mock ok`                                    |
| 9   | Sideband real                                                                | webrtc     | personal | pendiente del dueño                   | `attempts[webrtc].sessionOutcome/closedReason`             |
| 10  | Versión: `v2` rechazada en webrtc, default `v1`                              | webrtc     | ninguna  | probado                               | decisión 6; `negotiatedVersion`                            |
| 11  | Oferta de Chromium: una `m=audio`, opus/48000                                | webrtc     | ninguna  | probado headless                      | decisiones 8–9; `offerAudioSections`                       |
| 12  | Media bidireccional real                                                     | webrtc     | personal | pendiente del dueño                   | `verdicts.speak`                                           |
| 13  | Fin de habla → primer audio                                                  | webrtc     | personal | pendiente del dueño                   | `measurements.endOfSpeechSummary`                          |
| 14  | Interrupción → silencio                                                      | webrtc     | personal | pendiente del dueño                   | `measurements.bargeInSummary`                              |
| 15  | Tarea con herramienta durante la llamada                                     | webrtc     | personal | pendiente del dueño                   | `continuity.toolTurnDuringCall/toolItemTypes`              |
| 16  | Colgar                                                                       | webrtc     | personal | mock `pass`; real pendiente del dueño | `verdicts.hangup`                                          |
| 17  | Seguir escribiendo en el mismo thread                                        | —          | personal | pendiente del dueño                   | `continuity.textTurnAfterHangup`                           |
| 18  | Ítems de transcripción persistidos en el thread                              | —          | personal | pendiente del dueño                   | `continuity.transcriptItemsInThread/threadItemTypes`       |
| 19  | Plan de la cuenta que habilita la voz                                        | —          | personal | pendiente del dueño                   | `account.planType` + `verdicts.negotiate`                  |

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
- La respuesta de `thread/realtime/start` no confirma nada: esperar `started` + `sdp`, o `error` + `closed`.
- Websocket exige API key. Con una cuenta ChatGPT el camino es webrtc.
- Webrtc negocia `v1` por defecto y rechaza `v2`.
- La página usa una sola transceiver `sendrecv`: `addTrack(mic)` sin otra transceiver de recepción.
- `outputAudio/delta` y `transcript/*` quedan fuera del log durable.
- El `CODEX_HOME` de un ensayo nunca es el del usuario.

## Cómo repetir

El probe vive en [`realtime-probe/main.ts`](../../packages/effect-codex-app-server/test/examples/realtime-probe/main.ts) y corre con `vp run probe:realtime` desde `packages/effect-codex-app-server`. El guion de la corrida real está en el [procedimiento del dueño][procedimiento]. V2 repite el mismo guion para comparar p95.

[diseño]: ../../.humanlayer/tasks/issue-2-codex-realtime-probe/03-design-discussion-codex-realtime.md#decisiones-tomadas
[procedimiento]: ../../.humanlayer/tasks/issue-2-codex-realtime-probe/05-spec-tecnica.md#procedimiento-del-dueño

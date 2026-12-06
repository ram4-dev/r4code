---
date: 2026-12-06
git_commit: 541fc5b97
branch: agent/issue-2-v1-probar-una-llamada-realtime-de-codex-7gzf
repository: ram4-dev/r4code
topic: Codex app-server realtime, uso actual en T3, audio en clientes y patrones de prueba
type: research
tags: [codex, app-server, realtime, webrtc, audio, probes]
status: complete
---

# Research · Codex realtime en el estado actual

## Research Question

Ver [01-research-questions-codex-realtime.md](01-research-questions-codex-realtime.md) (A: paquete de protocolo; B: servidor; C: binario 0.174.0 y docs; D: audio en clientes y patrones de prueba).

## Research Methodology

Cuatro `rstack:factory-researcher` en paralelo, uno por sección, solo lectura. C generó los esquemas del binario local en `/tmp/claude-1001/-home-agents--t3-worktrees-r4code-agent-issue-2-v1-probar-979fb3d741e7a752/55268017-8174-44c2-933b-28a2ea9f4a2d/scratchpad/codex-schema/{json,ts,jsonx,tsx}` (`x` = `--experimental`) y leyó el fuente público `openai/codex@rust-v0.174.0`. No se inició ninguna sesión ni request autenticado. Hallazgos de D en detalle: [02-research-D-clients-probes.md](02-research-D-clients-probes.md).

## Summary

- El binario `codex-cli 0.174.0` (`/home/agents/.local/bin/codex`) expone 7 requests `thread/realtime/*` experimentales y 11 notificaciones. Requieren `initialize.capabilities.experimentalApi: true`.
- El paquete de T3 tiene las 11 notificaciones tipadas, pero ningún request realtime: el generador descarta los requests experimentales. Hoy solo se pueden enviar con `client.raw.request` sin tipos.
- El servidor no usa realtime. Las notificaciones realtime se decodifican y se descartan sin handler.
- Transporte: websocket (default, el app-server abre el WS y el audio viaja por JSON-RPC, **exige API key**) o webrtc (el cliente manda una oferta SDP, el app-server hace POST a `/realtime/calls` y devuelve la respuesta en `thread/realtime/sdp`; usa la auth del provider, posiblemente ChatGPT — inferido del código, no probado).
- La auth local de `~/.codex` es `auth_mode=chatgpt`, sin API key. No hay `config.toml` ni `CODEX_HOME`.
- No hay WebRTC de audio en ningún cliente; sí captura de micrófono para dictado en web, desktop y mobile.
- No hay probes ni tests contra Codex real, ni tests de realtime. Existe un probe manual mínimo (`vp run probe`).

## Detailed Findings

### 1. Protocolo realtime del binario 0.174.0

Requests (todas `#[experimental]`; `common.rs#L1169`):

| Método                         | Params                                                                                                                                                                                                                                                                                      | Respuesta                                             |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `thread/realtime/start`        | `{threadId, outputModality: "text"\|"audio", transport?, version?: "v1"\|"v2"\|"v3", model?, prompt?, realtimeSessionId?, voiceSessionId?, includeStartupContext?, initialItems?, realtimeStartInstructions?, realtimeEndInstructions?, clientManagedHandoffs?, codexResponsesAsItems?, …}` | `{}`                                                  |
| `thread/realtime/appendAudio`  | `{threadId, audio: ThreadRealtimeAudioChunk}`                                                                                                                                                                                                                                               | `{}`                                                  |
| `thread/realtime/appendText`   | `{threadId, text, role}`                                                                                                                                                                                                                                                                    | `{}`                                                  |
| `thread/realtime/appendSpeech` | `{threadId, text}`                                                                                                                                                                                                                                                                          | `{}`                                                  |
| `thread/realtime/stop`         | `{threadId}`                                                                                                                                                                                                                                                                                | `{}`                                                  |
| `thread/realtime/listVoices`   | `{}`                                                                                                                                                                                                                                                                                        | `{voices: {v1[], v2[], v3?[], defaultV1, defaultV2}}` |
| `thread/realtime/list`         | `{threadId, sessionId?, cursor?, limit?, …}`                                                                                                                                                                                                                                                | historial paginado                                    |

- `transport`: `{type:"websocket"} | {type:"webrtc", sdp} | {type:"existingCall", callId}`. Sin `transport` → websocket (`core/src/realtime_conversation.rs#L1783-L1786`). Con webrtc la versión por defecto es v1 y v2 se rechaza (`#L1808-L1816`, `#L1936-L1950`).
- `ThreadRealtimeAudioChunk = {data: string, sampleRate, numChannels, samplesPerChannel|null, itemId|null}`; la sesión hacia OpenAI usa `audio/pcm` 24 kHz (`codex-api/.../methods_v1.rs#L60-L62`).
- Notificaciones: `started {threadId, realtimeSessionId|null, version}`, `sdp {threadId, sdp}`, `outputAudio/delta {threadId, audio}`, `transcript/delta {threadId, role, delta}`, `transcript/done {threadId, role, text}`, `itemAdded {threadId, item}`, `item/started` y `item/completed {threadId, item: realtimeSessionStarted|transcriptSegment|bemItemPromoted|realtimeSessionClosed{outcome}}`, `item/transcript/delta`, `error {threadId, message}`, `closed {threadId, reason|null}`.
- `start` responde `{}`; el arranque se confirma con `thread/realtime/started`.
- Features (`codex features list`): `realtime_conversation` "removed" e ignorado; `in_app_voice` stable y true (es permiso, no garantía); `realtime_frames_local` en desarrollo. Config: `experimental_realtime_ws_base_url`, `experimental_realtime_webrtc_call_base_url`, `[realtime] version/type`.
- Docs públicas: el README del app-server no documenta realtime (solo menciona en `README.md#L469-L470`); `account/voiceSettings/*` ligado a cuenta ChatGPT (L747). No hay documentación de qué plan incluye voz (help.openai.com/articles/11369540 dice que consume cuota de Codex).
- Testing upstream: `codex-rs/app-server/tests/suite/v2/realtime_conversation.rs` con `login_with_api_key("sk-test-key")` y servidores mock vía `experimental_realtime_*_base_url`.

### 2. Autorización exigida

- Websocket: `realtime_api_key()` busca API key en provider, `experimental_bearer_token`, auth guardada o `OPENAI_API_KEY`; si no, falla con `"realtime conversation requires API key auth"` (`realtime_conversation.rs#L2493-L2516`).
- Webrtc: crea la llamada con la auth normal del provider (`core/src/client.rs#L1015-L1053`); con base `/backend-api` usa la forma de request de ChatGPT (`codex-api/src/endpoint/realtime_call.rs#L78`).
- Local: `~/.codex/auth.json` claves `OPENAI_API_KEY` (null), `auth_mode` (`chatgpt`), `last_refresh`, `tokens`. Sin `OPENAI_API_KEY` en el entorno.

### 3. Paquete `packages/effect-codex-app-server`

- Notificaciones realtime tipadas: `src/_generated/meta.gen.ts:203-213` (métodos), `:548-558` (tipos), `:894-905` (decoders); formas en `schema.gen.ts:54854-54978`.
- Requests realtime: ninguno en `CLIENT_REQUEST_METHODS` (`meta.gen.ts:3`). Quedan definiciones sueltas: `ClientRequest__ThreadRealtimeStartTransport` (`schema.gen.ts:48388-48414`), `…AudioChunk` (`:48343-48375`), `…InitialItem` (`:48377-48386`), `RealtimeVoice`, `RealtimeOutputModality`, `RealtimeConversationVersion` (`:47943-47989`).
- Generador: `scripts/generate.ts:16` fija `UPSTREAM_REF 687a119f…` (Codex 0.159). `:69-72` descarta requests experimentales salvo `thread/settings/update`, agregado a mano en overrides (`:164-262`). Se regenera con `vp run generate`.
- Cliente: `CodexAppServerClient` (`src/client.ts:39-80`) con `request`/`notify` tipados, `handleServerNotification`, `handleUnknownServerRequest/Notification` y `raw.request(method, payload)` sin tipos (`src/protocol.ts:62-65`, `:536-569`).
- Arranque: el paquete no lanza el proceso; recibe el handle en `layerChildProcess` (`client.ts:306-321`). Transporte JSONL por stdio sin `jsonrpc`, ids incrementales. Handshake `initialize` + `initialized` lo hace el llamador (ej. `test/examples/codex-app-server-probe.ts:13-57`, que manda `experimentalApi: true`).
- Testing patterns: `@effect/vitest`; `protocol.test.ts` con stdio en memoria; `client.test.ts:21-37` con par simulado `test/fixtures/codex-app-server-mock-peer.ts` (responde -32601 a lo desconocido); `schema.test.ts`; `replay.ts:383-406`. Ningún test de realtime. `vp run probe` = `node test/examples/codex-app-server-probe.ts` (`CODEX_BIN`), solo `initialize`, `account/read`, `skills/list`.

### 4. Servidor (`apps/server`)

- Thread lifecycle: `ProviderTurnStartService.ts:2039-2050, 2135-2156` elige `ensureThread` (`thread/start`, `CodexAdapterV2.ts:8888-8942`) o `resumeThread` (`thread/resume` con `excludeTurns: true`, `:8943-9020`). Turnos: `startNativeTurn` → `turn/start` (`:8413-8509`).
- Mapeo: `providerThread.nativeThreadRef.nativeId` (`:1105-1146`) + `appThreadByNativeThread` en memoria.
- Lanzamiento: `binaryPath || "codex"` con `app-server -c thread_unload_delay_secs=0` (`CodexAdapterV2.ts:2111-2133`, `provider/codexLaunchArgs.ts:19-28`); `initialize` con `experimentalApi: true` y `optOutNotificationMethods` (`:359-363`).
- Versión: no se fija; se valida el userAgent contra `provider/model-manifest.json:4-23` (`>=0.156.0` supported, recomendada `>=0.159.0`). Modo managed instala 0.166.0 (`CodexInstallation.ts:78-118`).
- Auth: modo existing usa `CODEX_HOME`/shadow home + `account/read` (`CodexDriver.ts:204-209`, `CodexProvider.ts:760-830`); managed usa OAuth ChatGPT propio con provider `openai_token_sharing` y `supports_websockets=false` (`CodexManagedRuntime.ts:25-27, 119-127`).
- Realtime: no usado. `EventNdjsonLogger.ts:50, 61-62, 195-219` marca `outputAudio/delta` y `transcript/delta` como transitorios fuera del log NDJSON.
- Testing patterns: `CodexAdapterV2.test.ts` con replay testkit y fixtures `orchestration-v2/testkit/fixtures/*/codex_transcript.ndjson`, grabadas con `apps/server/scripts/record-codex-app-server-replay-fixture.ts`.

### 5. Audio en clientes y patrones de prueba

Ver [02-research-D-clients-probes.md](02-research-D-clients-probes.md). Puntos clave: dictado PCM en web (`apps/web/src/speech/*`), `RTCPeerConnection` solo para vídeo de dispositivos (`packages/client-runtime/src/device/stream.ts:946`), entitlements de micrófono en macOS (`scripts/build-desktop-artifact.ts:1412, 2911`), Scenarios con `Replay (dev)` sin protocolo específico de proveedor (`docs/internals/15_testing.md:50-62`), reglas de scripts en `docs/internals/17_scripts.md`, capacidades de proveedor en `docs/internals/03_providers.md:3-46`. No existe página de decisión de capacidad para Codex realtime.

## Code References

- `packages/effect-codex-app-server/scripts/generate.ts:16, 69-72, 164-262`
- `packages/effect-codex-app-server/src/_generated/meta.gen.ts:3, 203-213, 894-905`
- `packages/effect-codex-app-server/src/protocol.ts:62-65`
- `packages/effect-codex-app-server/test/examples/codex-app-server-probe.ts`
- `apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts:359-363, 2111-2133, 8413-9020`
- `apps/server/src/provider/model-manifest.json:4-23`
- https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/core/src/realtime_conversation.rs

## Architecture Documentation

```mermaid
sequenceDiagram
  participant C as Cliente (micrófono/parlantes)
  participant A as codex app-server (stdio JSON-RPC)
  participant O as OpenAI realtime
  C->>A: thread/realtime/start {threadId, transport:{webrtc, sdp:offer}}
  A->>O: POST /realtime/calls (auth del provider)
  A-->>C: {} + thread/realtime/started
  A-->>C: thread/realtime/sdp {sdp: answer}
  C<<->>O: media WebRTC directa
  A-->>C: transcript/*, item/*, error, closed
  C->>A: thread/realtime/stop
```

## Open Questions

- Si webrtc con `auth_mode=chatgpt` alcanza para negociar (inferido del código, no probado).
- Qué plan o cuenta habilita la voz de Codex.
- Si una tarea con herramienta pedida por voz corre como turno del mismo thread y aparece en `thread/read` (no investigado).

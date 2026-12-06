---
type: research-findings
task: issue-2-codex-realtime-probe
section: D
---

# D · Audio en clientes y patrones de prueba (estado actual)

## Pregunta 7 · Audio/micrófono existente

Hay captura de micrófono para dictado en web, mobile y desktop, y reproducción de audio en mobile. No hay WebRTC de audio ni uso de `realtime` fuera del esquema generado de Codex.

### Web (`apps/web`)

- `getUserMedia` solo para dictado: `apps/web/src/speech/requestMicrophone.ts:9,15` (reintenta con `{audio:true}`; tests en `requestMicrophone.test.ts:28-35`).
- Captura PCM con `AudioContext` + `AudioWorkletNode "t3-pcm-capture"`: `apps/web/src/speech/browserPcmCapture.ts:36-37,100-104`; worklet `apps/web/src/speech/pcmWorklet.ts:9`.
- Gate de soporte: `apps/web/src/speech/useEnvironmentSpeechInput.ts:527-528` (getUserMedia + AudioWorkletNode).
- `MediaRecorder` solo para grabar el tab del navegador integrado (video): `apps/web/src/browser/browserRecording.ts:269-281`.
- Tests: `browserPcmCapture.browser.test.ts:10,43` y `browserVoiceInput.browser.test.ts:33-63` espían `getUserMedia`/stubean AudioContext.

### Cliente compartido (`packages/client-runtime`)

- Controlador de dictado y errores de permiso: `packages/client-runtime/src/voice-input/controller.ts:17-21,400,457`; envío de audio: `voice-input/stream.ts:165`.
- WebRTC existe solo para vídeo de dispositivos (simulador): `packages/client-runtime/src/device/stream.ts:464,946,1102,1130,1357` (`RTCPeerConnection`, con fallback MJPEG). Test: `device/stream.test.ts`.

### Servidor (`apps/server`)

- Dictado: `apps/server/src/speech/SpeechService.ts:45-47` (PCM 16 kHz, máx 5 min), `speech/stream.ts`, `speech/CloudSpeech.ts`, `speech/native.ts`, `speech/silero.ts`; nativo Apple en `native/apple-speech/AppleSpeechEngine.swift`.
- `MediaRecorder` en página headless para grabar preview: `apps/server/src/preview/ServerBrowserPage.ts:1344-1346`. `headlessChrome.ts:462` elimina `RTCPeerConnection` de la página renderizada.
- `grep -i realtime` en `apps/server/src`, `apps/web/src`, `apps/mobile/src`, `packages/client-runtime/src`, `packages/contracts/src`: solo coincidencias en tests no relacionados (p. ej. `steadyShells.test.ts`, `threads-atoms.test.ts`); ningún uso de `thread/realtime/*`. Los únicos tipos realtime están en `packages/effect-codex-app-server/src/_generated/schema.gen.ts`.

### Desktop (Electron)

- Handlers de permiso de media (audio -> "microphone", video -> "camera") para el navegador integrado: `apps/desktop/src/preview/BrowserSession.ts:186-187,214-223,784-789,899-923`; tests `BrowserSession.test.ts:495-601`.
- Reinicio del AudioService de Chromium tras fallo de PulseAudio con getUserMedia: `apps/desktop/src/electron/ElectronAudio.ts:20-40`.
- Ayudante de permisos macOS solo para `screen-recording` y `accessibility`: `apps/desktop/src/permissions/MacPermissionHelper.ts:16-19`.
- Empaquetado macOS (`scripts/build-desktop-artifact.ts`): entitlement `com.apple.security.device.audio-input` y `device.camera` (:1405-1413, comentario: para que terminales y agentes hijos hereden el acceso TCC); `NSMicrophoneUsageDescription` = "T3 Code lets commands run by terminals and coding agents use the microphone." (:2911-2912). El texto habla de comandos de terminal/agentes, no de voz de la app.
- Linux/Windows: `apps/desktop/resources` solo tiene `dmg`, `installer.nsh`, `linux`; no encontré declaración de micrófono en ellos.

### Mobile

- `apps/mobile` (Expo): plugin `expo-audio` con `microphonePermission: "Allow T3 Code to use your microphone for voice input."` (`apps/mobile/app.config.ts:407-409`, y otra entrada :419-429 con comentario sobre `RECORD_AUDIO`); dependencia `expo-audio 58.0.12` (`apps/mobile/package.json:89`, parche `patches/expo-audio@58.0.12.patch`).
- Grabación/permiso/reproducción: `apps/mobile/src/native/voiceRecorder.ts`, `voiceRecorder.android.ts`, `voiceTranscription.android.ts`; `apps/mobile/src/features/voice-input/{VoiceInputProvider.tsx,voiceRecordingPermission.ts,usePlaybackAudioPlayer.ts:2}`; tests `voiceInputSession.test.ts`, `voiceRecordingPermission.test.ts`, `lazyVoiceRecorder.test.ts`.
- `apps/mobile-nitro`: `ios/ReactNitro/Info.plist:33-34` (`NSMicrophoneUsageDescription`), `android/app/src/main/AndroidManifest.xml:5` (`RECORD_AUDIO`), módulo nativo `Modules/T3Voice/{ios/HybridT3Voice.swift,android/.../HybridT3Voice.kt}`, reproductor `Modules/T3UIKit/ios/HybridAudioPlayer.swift`.
- WebRTC de audio en mobile: no encontrado.

### Contratos

- Preferencia de micrófonos por dispositivo: `packages/contracts/src/settings.ts:399-406,603-606`; permiso `"microphone"` en `packages/contracts/src/device.ts:429`.

## Pregunta 8 · Patrones de prueba contra proveedores reales y dónde se documentan capacidades

### Tests con mock/fixture (sin proveedor real)

- Cliente Codex: `packages/effect-codex-app-server/src/client.test.ts:20-45` lanza un par simulado `test/fixtures/codex-app-server-mock-peer.ts` con `process.execPath` por stdio; también `protocol.test.ts`, `schema.test.ts`, `replay.ts`.
- `apps/server/src/provider/Drivers/CodexDriver.test.ts` (p. ej. :367,511 con `it.effect.skipIf(windowsHost)`).
- Marcadores condicionales encontrados: solo `skipIf` por plataforma. No encontré tests "live" contra Codex real ni variable de entorno tipo `T3_LIVE`. `docs/internals/15_testing.md:20`: `it.live` es reloj real, "only for subprocess or network fixtures".

### Scenarios

- `vp run scenarios` y `vp run scenarios:prove scripts/scenarios/<name>.e2e.ts --base main` (`package.json:47` -> `scripts/prove-scenario.ts`); archivos `scripts/scenarios/*.e2e.ts` (p. ej. `acp-*.e2e.ts`).
- Usan el agente gratuito `Replay (dev)`; no cubren shell/IPC de desktop, Android, comportamiento de protocolo específico de un proveedor (replay habla ACP genérico) ni rendimiento/tiempos (`docs/internals/15_testing.md:50-62`). Variables extra: `T3_SCENARIO_INHERIT_ENV` (:60).

### Evals

- `evals/` (README: `evals/README.md`): ejecutan modelos reales y pagos sobre texto de T3 (mcp-tool-use, thread-titles, pr-content, voice-cleanup, test-signal, workflow-authoring); claves en `.env` raíz, `pnpm <eval> --out runs/<name>` desde `evals/`; CI no las ejecuta. Ninguna mide audio ni Codex realtime.

### Scripts de probe/smoke

- `scripts/`: `smoke-desktop-app.ts`, `smoke-cli-archive.ts`, `release-smoke.ts`, `mobile-e2e.ts`, `mobile-behavior.ts`, `mobile-audit.ts`, `mobile-showcase.ts`; reglas de scripts (Effect, `effect/cli`, `import.meta.main`) en `docs/internals/17_scripts.md:1-15`. Ninguno es un probe de proveedor Codex; no encontré script de probe manual del app-server.

### Documentación de capacidades de proveedor

- `docs/internals/03_providers.md:3-46`: capacidades y permisos pertenecen al adaptador; los clientes leen capacidades declaradas, nunca nombres de proveedor; "A capability left enabled that fails at runtime is a bug" (:45-46). También `docs/internals/adding-a-provider.md`.
- `docs/r4code/plan.md`: V1 (issue #2) en tabla :16; criterios V1 en :70-73 (conservar versión, autorización exigida y resultado de negociación; medir fin de habla -> primer audio e interrupción -> silencio; registrar fallos de acceso por cuenta y versión); requisitos V2 en :113 (estados visibles, audio fuera del log durable, transcripción pendiente de política, en mobile verificar transporte y micrófono antes del botón); V3 audio a audio :143.
- No existe todavía una página dedicada a decisiones de capacidad de Codex realtime: no encontrado.

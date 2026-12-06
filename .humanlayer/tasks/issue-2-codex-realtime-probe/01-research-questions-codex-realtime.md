---
type: research-questions
task: issue-2-codex-realtime-probe
---

# Research questions

## A · Protocolo del app-server de Codex en T3 (`packages/effect-codex-app-server`)

1. ¿Qué métodos, requests y notificaciones `realtime` define hoy el paquete (nombres, parámetros, respuestas, notificaciones de SDP/audio/transcripción/cierre)? ¿De qué versión del app-server se generaron esos esquemas, cómo se regeneran y qué cliente tipado expone el paquete para invocarlos?
2. ¿Cómo arranca y se comunica el cliente del paquete con el proceso `codex app-server` (stdio JSON-RPC, handshake `initialize`, capacidades experimentales, manejo de métodos desconocidos)? ¿Qué tests o fixtures existen y cómo se escriben?

## B · Uso de Codex en el servidor (`apps/server/src/orchestration-v2` y adaptador del proveedor Codex)

3. ¿Cómo crea, reanuda y continúa el servidor un thread de Codex (thread/start, thread/resume, turn/start) y cómo mapea el thread de T3 al `threadId` del app-server? ¿Qué binario y versión usa, cómo se fija, y cómo se resuelve la autenticación (login ChatGPT, API key, `CODEX_HOME`)?
4. ¿Existe hoy en el servidor algún uso de métodos `realtime` o de audio? ¿Cómo se manejan notificaciones del app-server que el adaptador no conoce?

## C · Binario Codex 0.174.0 y documentación pública

5. ¿Qué expone el binario `codex` 0.174.0 instalado en esta máquina sobre realtime (`codex app-server generate-json-schema`/`generate-ts` o equivalente): parámetros de `thread/realtime/start` y métodos hermanos, transporte (WebRTC, websocket, audio PCM por JSON-RPC), formato de audio, requisitos de autenticación o de plan, flags experimentales? ¿Qué dice la documentación o el código fuente público de `openai/codex` (app-server protocol, realtime) al respecto? Devolver links.
6. ¿Qué modo de autenticación tiene configurado el `codex` de esta máquina (solo el tipo: chatgpt/apikey/ninguno; nunca valores) y qué cuenta/plan requiere realtime según la documentación?

## D · Audio en los clientes y patrones de prueba del repo

7. ¿Hay en web, desktop (Electron), mobile o servidor código existente de micrófono, WebRTC, `getUserMedia`, dictado o reproducción de audio? ¿Qué permisos de micrófono declara el empaquetado desktop?
8. ¿Qué patrones usa el repo para pruebas contra proveedores reales o probes manuales (scripts en `scripts/`, Scenarios con `vp run scenarios:prove`, evals, tests "live" marcados) y dónde se documentan decisiones de capacidad de proveedores (`docs/r4code`, `docs/internals/03_providers.md`)?

## Key Context Pointers

- `packages/effect-codex-app-server`
- `apps/server/src/orchestration-v2`
- `docs/internals/03_providers.md`, `docs/internals/15_testing.md`, `docs/r4code/plan.md`
- Binario: `/home/agents/.local/bin/codex` (`codex-cli 0.174.0`), `~/.codex/` (no leer valores de `auth.json`)
- Repo público: https://github.com/openai/codex (`codex-rs/app-server-protocol`, `codex-rs/app-server`)

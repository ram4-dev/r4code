---
date: 2026-12-06
git_commit: 541fc5b97
branch: agent/issue-3-g1-verificar-ida-y-vuelta-e-historial-co-7lpu
repository: ram4-dev/r4code
topic: Grok Bot channels, repo transports and trial environment
type: research
tags: [grok-bot, webhook, mcp, secrets, evidence]
status: complete
---

# Research · Grok Bot, transportes del repo y entorno de ensayo

## Research Question

Preguntas 1–7 de `01-research-questions-grok-bot-proxy.md`.

## Research Methodology

Tres `rstack:factory-researcher` (Opus) en paralelo: A docs públicas de Grok Bot (leídas 2026-12-06, todas cargaron; el fetch resume con un modelo, las citas pueden estar reformuladas), B código del repo, C evidencia y entorno de la máquina (sólo nombres, nunca valores). Los investigadores no podían escribir; el coordinador sintetizó sus informes.

## Summary

- **El único canal documentado de entrada desde afuera es una rutina con webhook.** POST con `Authorization: Bearer <key>`. `200` = aceptado (o filtrado), no respondido. La respuesta del bot aparece sólo en el chat de la app. No hay API pública para mandar a un bot ni para leer historial.
- **Grok Bot es cliente MCP**, no servidor: consume MCP (Streamable HTTP, SSE, stdio; OAuth 2.1/PKCE o Bearer estático). Puede conectarse al MCP de T3/R4Code; T3 ya ofrece la entrada "Grok Bot" en _Use T3 Code in another app_.
- **Identidad:** el único ID documentado de un bot es el del Share link (`grokbot://app/v1/prompt?id=<bot-id>&text=`, sólo precarga, no envía). No hay ID de conversación documentado.
- **Historial:** conversaciones sincronizadas entre dispositivos con sesión; nada documentado para leerlas desde afuera. **Revocación de clave de webhook:** no documentada (la página dice explícitamente que no hay rotación).
- **Voz:** voice chat sólo dentro de la app, un bot a la vez; llamadas telefónicas US-only con confirmación. Ningún canal de audio accesible desde afuera.
- **Entorno:** no hay cuenta, credencial, CLI ni conector de Grok/Cursor/xAI en la máquina. Tailscale activo (`ovh-agents`). El repo no tiene ninguna matriz de capacidades previa ni ubicación definida para la "decisión escrita de capacidad".

## Detailed Findings

### A1 · Producto y superficies

- Bot = "durable AI teammate with a name, a job, its own conversation" (`docs.grok.com/grok-bot/bots`). Superficies: desktop (completo), iPhone/Android (chat, dictado, voice chat v1.18+), X Chat (gradual, requiere plan), Slack/email (`chat-and-collaboration`, `mobile`).
- Cada bot tiene email `name@mail.grokbot.com` no renombrable (`computer-and-apps`). Ruta de entrada adicional: trigger "Bot email" (remitentes no autenticados se ignoran por defecto) (`routine-triggers`).
- Inferido, no oficial: foro de Cursor describe un gateway local privado (puerto 1340, `listAgents`/`sendPrompt`) y lo llama no soportado (https://forum.cursor.com/t/grok-bot-can-i-send-it-a-message-from-outside/168199).

### A2 · Rutinas con webhook son la única entrada documentada

- `routine-triggers#webhooks`: URL y clave en el panel de la rutina; body JSON opcional que el bot recibe junto con la instrucción de la rutina. Límites: 300 runs/h global, 200/h por rutina, 50 rutinas por bot, 20 registros de ejecución. Sobre el límite: `Automation run rate limit exceeded`, sin reintento. No documentados: tamaño máximo, formato de URL, reintentos.
- Skill `tooling/pstack/skills/make-bot-ui/SKILL.md:37` (fuente secundaria, escrita para el agente de Grok Bot): URL `https://api2.cursor.sh/automations/webhook/<id>`; headers `Authorization: Bearer` y `X-Automation-Key` (`:63-64`); 8 s, un intento (`:66-67`); la wake llega como turno `[routine]` con `<webhook_event>` (`:107`).
- Cada respuesta y cada run consumen uso del pool semanal (`chat-and-collaboration`, `faq`).
- DM de bot personal desde Slack: la respuesta cae en "the app chat, not Slack" (`chat-and-collaboration`).

### A3 · Historial, iniciativa, revocación, voz

- "The same Bots and conversations sync across your signed-in devices" (`faq`). Única exportación: transcripción de llamada.
- Iniciativa: sólo el bot primario escribe espontáneamente (ofertas de trabajo, rutinas sugeridas, alertas) (`initiative`).
- Conectores se quitan en la app o en el servicio fuente (`approvals-security-and-privacy`). Webhook key: sin rotación/revocación documentada.

### B1 · Transportes de webhook del repo

- `apps/server/src/mcp/McpWebhookTransport.ts:25-121` sólo valida destinos (rechaza IPs no públicas, re-resuelve DNS al conectar, no sigue redirects; `T3CODE_MCP_WEBHOOK_ALLOWED_HOSTS` en `:13-18`).
- Saliente general: MCP Events de effect (`effect/src/ai/internal/mcpWebhooks.ts`), Standard Webhooks HMAC, 5 intentos con backoff, 10 s por intento. Entrante: `apps/server/src/scheduledTasks/webhookRoute.ts:37-194` (1 MiB, últimas 50 entregas, dedupe en `067_WebhookDedupe.ts`).
- No existe código que envíe mensajes a un Grok Bot ni lea su historial.

### B2 · Grok y credenciales en el repo

- "Grok Build" = proveedor `cursor` (`packages/provider-cursor/src/server/driver.ts:69,111`; `docs/user/providers-grok.md`). Grok Bot: sólo `apps/web/src/components/mcp/mcpApps.ts:90-104` (copia mensaje "Add the MCP server <url>" y abre `grokbot://app/v1/prompt?text=`) y `apps/desktop/src/electron/ElectronShell.ts:24-33`.
- Credenciales: `ServerSecretStore` (0600 en dir 0700, `apps/server/src/auth/ServerSecretStore.ts:175,233-278`). `request_secret` devuelve `secret-ref:<hex32>` de un uso, 24 h (`apps/server/src/secrets/SecretRequests.ts:34-39,72-135`) o archivo privado con `delivery: "file"`.

### C1 · Evidencia

- El plan exige "una decisión escrita de capacidad, aunque el proveedor no ofrezca la operación" (`docs/r4code/plan.md:11`) y resultado "Identidad, ida y vuelta, alcance de historial y soporte de llamada documentados por cuenta" (`:17`). Guion en `:75-79`. Ninguna ubicación ni formato definidos.
- `AGENTS.md`: capturas a GitHub, nunca commiteadas; planes/research no se commitean. `docs/issue-workflow.md`: evidencia en cliente real; pruebas con cuentas externas pendientes se identifican por separado; prohibido consumir cuentas personales sin autorización.
- Scenarios (`docs/internals/15_testing.md:48-62`) no cubren protocolo de proveedor externo.

### C2 · Entorno

- Sin `grok`, `cursor`, `xai`, `op` en PATH. Sin `~/.cursor`, `~/.grok`, `~/.config/{grok,xai,cursor}`. Sin variables ni secretos con esos nombres. `~/pstack/grok-voice` es un plugin de skills, no credencial.

## Code References

- `apps/web/src/components/mcp/mcpApps.ts:90-104`
- `apps/server/src/mcp/McpWebhookTransport.ts:13-121`
- `apps/server/src/scheduledTasks/webhookRoute.ts:37-194`
- `apps/server/src/secrets/SecretRequests.ts:34-135`
- `tooling/pstack/skills/make-bot-ui/SKILL.md:14-115`
- `docs/r4code/plan.md:11,17,44,75-79`

## Open Questions

- Qué cuenta de Grok Bot de ensayo existe y con qué autorización (no hay ninguna en la máquina).
- Si una rutina puede devolver la respuesta llamando una herramienta MCP de R4Code (Grok Bot consume MCP; no hay ejemplo documentado de rutina → herramienta de retorno).
- Formato de URL del webhook y si `X-Automation-Key` es obligatorio.

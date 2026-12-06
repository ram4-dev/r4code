---
type: research-questions
issue: 4
---

# Research questions

1. ¿Qué es un "dot" de ChatGPT según la documentación pública de OpenAI? ¿Cómo se crea, qué identificador estable tiene, a qué cuenta pertenece y por qué superficies se puede conversar con él (app web, apps móviles, escritorio, API, Apps SDK, MCP, links compartidos, mensajería de terceros u otras)?
2. ¿Qué mecanismos documentados existen para que un tercero o un cliente externo envíe mensajes a un dot y reciba su respuesta? Para cada uno: autenticación, permisos o scopes que concede, cómo se revocan, si expone el historial previo, si emite eventos o webhooks, límites y términos de uso que apliquen a la automatización.
3. ¿Qué dice la documentación sobre llamadas de voz con un dot (modo voz, realtime, llamadas) y si esa voz está disponible fuera de la app oficial? ¿Qué diferencia hay entre hablar con un dot y usar la Realtime API genérica?
4. ¿Cómo está construido el navegador embebido de escritorio en `apps/desktop/src/preview`? Particiones/perfiles de sesión y su persistencia, importación de sesiones de navegador (`BrowserImport`), automatización (CDP relay, `PreviewAutomationBroker`), passkeys, y qué operaciones expone a agentes por MCP.
5. ¿Cómo funcionan en `apps/server/src/mcp` las conexiones a servidores MCP externos (`McpClientOAuth`, `McpGateway`, `AgentMcpServers`, `McpWebhookTransport`)? Cómo se guardan y revocan credenciales, qué identidad usa cada llamada y qué pasa al reiniciar.
6. ¿Qué convenciones tiene el repo para registrar resultados de un ensayo o investigación (docs en `docs/r4code/`, `docs/internals/`, escenarios en `vp run scenarios:prove`, scripts descartables)? ¿Existe ya algún conector a un chat externo, o un modelo de "vínculo" con cuenta remota, en server, contracts o client-runtime?
7. ¿Qué cuentas, perfiles o estados de prueba aislados están disponibles en este host para ensayos (sin leer secretos): skills `test-t3-app`, dev auth reutilizable, perfil dedicado del navegador de preview, variable `T3CODE_DEV_SEED`?

## Key Context Pointers

- https://help.openai.com/en/articles/20001530-getting-started-with-your-dot
- `apps/server/src/mcp`, `apps/desktop/src/preview`, `apps/desktop/src/preview/BrowserImport`
- `docs/r4code/plan.md` (sección "G1 y D1 · Dos ensayos de proxy" y tabla "Enviar a un bot externo")
- `docs/operations/00_development.md`, `docs/internals/15_testing.md`, `docs/internals/05_remote.md`
- `.claude/skills/test-t3-app` (o donde esté la skill), `tooling/pstack`

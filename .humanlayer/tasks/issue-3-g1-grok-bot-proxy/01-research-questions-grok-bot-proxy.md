---
type: research-questions
task: issue-3-g1-grok-bot-proxy
---

# Research questions

## A · Grok Bot como producto (documentación pública)

1. ¿Qué es un Grok Bot según su documentación oficial, qué superficies oficiales tiene (web, desktop, móvil, chat) y qué identificador estable expone para un bot y para una conversación?
2. ¿Qué canales documentados existen para que un sistema externo le envíe un mensaje a un bot existente y reciba su respuesta (DM, API, MCP, rutinas con webhook, herramientas de retorno)? ¿Cómo se autentica cada uno, qué devuelven y qué límites, cuotas o reglas de reintento documentan?
3. ¿Qué documenta el proveedor sobre historial (lectura de mensajes previos, eventos espontáneos, sincronización entre la app oficial y otros clientes), revocación de credenciales y llamadas de voz o audio con un bot?

## B · Repo: transportes y credenciales existentes

4. ¿Cómo funcionan hoy `apps/server/src/mcp/McpWebhookTransport.ts` y el resto de piezas que envían o reciben webhooks? ¿Qué forma tiene un envío saliente, cómo se guardan las claves y cómo se registran fallas y reintentos?
5. ¿Qué existe en el repo con el nombre Grok (proveedor, adaptador, CLI, skills como `tooling/pstack/skills/make-bot-ui`) y qué hace cada pieza? ¿Cómo se guardan y referencian credenciales de conectores (referencias opacas, `request_secret`, archivos de credenciales)?

## C · Repo: evidencia y entorno de prueba

6. ¿Dónde y con qué formato guarda este repo la evidencia de ensayos y decisiones de capacidad (`docs/r4code/`, `docs/internals/`, escenarios de `15_testing.md`, capturas)? ¿Hay ejemplos previos de una matriz de capacidades o un veredicto por operación?
7. ¿Qué hay disponible en esta máquina para ejecutar un ensayo con una cuenta externa: CLIs instalados relacionados con Grok o Cursor, estado de Tailscale, conectores o credenciales ya configurados (sólo presencia y nombre, nunca valores)?

## Key Context Pointers

- Plan del fork: `docs/r4code/plan.md` (secciones G1 y D1, P1, P2, tabla de decisiones de proxy)
- Perfil del flujo: `docs/issue-workflow.md`
- Skill: `tooling/pstack/skills/make-bot-ui/SKILL.md`
- Código: `apps/server/src/mcp`, `apps/server/src/mcp/McpWebhookTransport.ts`
- Docs del proveedor: https://docs.grok.com/grok-bot/chat-and-collaboration
- Seguridad: `SECURITY.md`, `docs/internals/04_environment-auth.md`
- Testing: `docs/internals/15_testing.md`

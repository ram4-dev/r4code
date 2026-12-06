---
date: 2026-12-06
git_commit: 541fc5b97
branch: agent/issue-4-d1-verificar-ida-y-vuelta-e-historial-co-l64c
repository: ram4-dev/r4code
topic: dots de ChatGPT, navegador de preview, MCP saliente y convenciones de ensayo
type: research
tags: [dots, openai, preview, mcp, proxy]
status: complete
---

# Research (síntesis)

## Research Question

Preguntas 1–7 de [01-research-questions-dot-proxy.md](01-research-questions-dot-proxy.md).

## Research Methodology

Tres `rstack:factory-researcher` en paralelo: documentación pública de OpenAI (Opus, web, sin sesión) → [02a](02a-research-dots-docs.md); código de `apps/desktop/src/preview` y `apps/server/src/mcp` (Sonnet, solo lectura) → [02b](02b-research-preview-mcp.md); convenciones del repo y estado de prueba (Sonnet, solo lectura, sin leer secretos) → [02c](02c-research-repo-conventions.md). El coordinador verificó contra las fuentes descargadas la página de canales y la de acceso.

## Summary

- Un dot es el agente personal persistente de una cuenta ChatGPT (uno por cuenta o miembro), con handle `@usuario-nombre`. Solo admins Enterprise ven un dot ID o service account.
- Canales documentados: ChatGPT (navegador de escritorio, app de escritorio, app móvil), Slack (DM o mención; responde al dueño por defecto), texting iMessage/RCS (beta Pro en EE.UU./CA/MX), atajos iOS y CarPlay.
- No hay API, webhook, MCP entrante ni Apps SDK para que un cliente externo le escriba a un dot o lea sus respuestas. Los ToU prohíben extraer Output de forma automática o programática.
- Historial por canal: Slack muestra solo los mensajes de Slack; la memoria del dot es compartida entre canales. ChatGPT muestra la conversación completa.
- Voz: solo dentro de la app oficial (botón teléfono en ChatGPT web de escritorio, escritorio y móvil; Shortcuts; CarPlay). Texting no admite llamadas. La Realtime API es genérica y no tiene la identidad ni el contexto del dot.
- Acceso: Pro disponible; Plus en despliegue gradual; Business y Enterprise según elegibilidad.
- En el repo: el navegador de preview tiene perfiles persistentes por partición (`persist:t3code-preview-profile-<hash>`), importación de cookies y automatización CDP/Playwright expuesta como tools `preview_*`. El gateway MCP sale a upstreams con un token por servidor, sin revocación upstream.
- No existe en el repo ningún conector a chat externo ni modelo de vínculo con cuenta remota. No hay convención para registrar ensayos; la evidencia va en Verification del PR y en la issue.
- Estado de prueba: `T3CODE_DEV_SEED=0`, `.t3` del worktree (aún no creado), skill `test-t3-app`. No se encontró una cuenta de ensayo de ChatGPT con dot, una sesión de ChatGPT en un perfil dedicado ni un workspace de Slack de ensayo.

## Detailed Findings

Ver [02a](02a-research-dots-docs.md) (canales, tabla por canal, citas), [02b](02b-research-preview-mcp.md) (particiones, CDP, gateway MCP, credenciales) y [02c](02c-research-repo-conventions.md) (convenciones, estado aislado).

## Open Questions

- Si existe una cuenta ChatGPT de ensayo con dot habilitado y quién autoriza su uso.
- Si existe un workspace de Slack de ensayo donde instalar la app ChatGPT y conectar el dot.
- Si la UI de ChatGPT funciona dentro de una partición de preview en Electron (login, passkeys fuera de macOS empaquetado, micrófono para la llamada).

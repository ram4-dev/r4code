---
type: research
issue: 4
questions: [1, 2, 3]
date: 2026-12-06
status: complete
---

# Research: dots de ChatGPT según la documentación pública

Investigador `rstack:factory-researcher` (Opus), WebFetch y WebSearch, sin iniciar sesión. Citas textuales; `[INF]` es inferido. Copia local descartable de las fuentes en el scratchpad de la sesión (no versionada).

## P1. Qué es un dot

- "a proactive assistant in ChatGPT" con "its own cloud computer" (https://help.openai.com/en/articles/20001530-getting-started-with-your-dot).
- Se crea en "chatgpt.com/dots in a desktop browser", app de escritorio o app iOS/Android. "Dots aren't supported on mobile web".
- Handle visible: "default handle is @yourname-dot", luego "@yourname-agentname". Solo admins Enterprise ven: "The identity is the dot's service account, or its dot ID when a service account isn't available" (https://learn.chatgpt.com/docs/enterprise/dots-admin-guide). No hay ID de usuario utilizable fuera de ChatGPT.
- "Each member can create one personal dot". "Only a dot's owner can direct it" (https://help.openai.com/articles/20001554). "Shared-dot management is not included".
- Acceso (https://learn.chatgpt.com/docs/dots#access): Pro 100/200/500 disponible (18+); Plus "Rolling out gradually"; Business Standard/Premium y Enterprise/Edu sujetos a elegibilidad del workspace.

## P2. Canales y mecanismos para un tercero

Fuente principal: https://learn.chatgpt.com/docs/dots/channels.

- "You reach the same dot through each connected contact method. Changing channels doesn't reset its memory. Slack conversations show the messages exchanged there; they don't mirror every message from other channels."
- **Slack**: "Connect Slack in your dot's profile. You can then send your dot a direct message or add it to a channel and mention it in a thread. By default, your dot responds to you in Slack." Requiere la app ChatGPT instalada en el workspace de Slack y el permiso de mensajería de dots (admin-guide). "Turning off a dot's Slack identity doesn't remove its access through the member's connected Slack account. Check both."
- **Texting** (beta, Pro en EE.UU., Canadá y México): iMessage o RCS. "Your dot can only text you, and you're the only one who can text your dot." "Group chats, phone calls, and FaceTime aren't currently supported through texting." Pasa por un proveedor y "not end-to-end encrypted" (help center).
- **iOS**: notificaciones con respuesta, share sheet, widget y Shortcuts ("The action opens ChatGPT and requires authentication").
- Teams solo en el anuncio inicial (https://openai.com/index/introducing-dots/). Email propio: "Soon, your dot will have its own email address" (https://openai.com/index/bringing-dots-to-more-people-in-chatgpt/).
- **No encontrado**: API, webhook, MCP entrante, Apps SDK o link compartido para enviar mensajes a un dot. Buscado en `developers.openai.com/llms.txt`, índices de API, Realtime, Sign in with ChatGPT, Workspace Agents, MCP y plugins, y WebSearch extended.
- Workspace Agents API (`POST api.chatgpt.com/v1/workspace_agents/{id}/trigger`) es otro producto y no menciona dots.
- Compliance API (solo Enterprise, lectura): exporta "user prompts and responses" con `client_id = DOTS`; retención 30 días (dots-security).
- Plugins/MCP en dots son el dot llamando a servicios externos, no al revés (https://learn.chatgpt.com/docs/dots).
- Revocación: Slack en dos lugares (identidad y plugin); texting con "Reply STOP"; desconectar un plugin "does not delete" lo ya obtenido.
- Términos: los Terms of Use prohíben "Automatically or programmatically extract data or Output" (https://openai.com/policies/row-terms-of-use/). No hay términos específicos de dots sobre automatización.

## P3. Voz

- "To call your dot, open its conversation and select the phone button. In the desktop app, you can also select Call in its profile." "Calls initiated by your dot are planned for after launch." Disponible en app móvil, app de escritorio y navegador de escritorio (channels).
- Fuera de la app: Shortcuts modo Call (abre ChatGPT) y CarPlay. No hay voz por API.
- Realtime API: producto genérico con "ephemeral client secret" y WebRTC/WebSocket (https://developers.openai.com/api/docs/guides/realtime). No menciona dots. [INF] No tiene el contexto del dot ("Calls use selected conversation context", tasks-and-memory).

## Tabla por canal

| Canal                                           | Enviar                           | Recibir       | Historial previo       | Espontáneos         | Voz                 | Auth                           | Revocación                              | Automatización                                       |
| ----------------------------------------------- | -------------------------------- | ------------- | ---------------------- | ------------------- | ------------------- | ------------------------------ | --------------------------------------- | ---------------------------------------------------- |
| ChatGPT web escritorio / app escritorio / móvil | Sí                               | Sí            | Sí, en la UI           | Sí (notificaciones) | Sí (botón teléfono) | Sesión ChatGPT                 | Pausa/borrado del dot, cierre de sesión | ToU prohíbe extracción programática                  |
| Widget/Shortcuts iOS, CarPlay                   | Abre la app                      | En la app     | No encontrado          | No encontrado       | Sí                  | Requiere autenticación         | No encontrado                           | ToU                                                  |
| Slack                                           | DM o mención (dueño por defecto) | Sí            | Solo mensajes de Slack | Sí                  | No                  | App ChatGPT en Slack + permiso | Identidad y plugin por separado         | ToU (lado OpenAI); API de Slack del lado del usuario |
| Texting iMessage/RCS (beta)                     | Sí (texto, foto, audio)          | Sí            | No encontrado          | Sí                  | No                  | Teléfono verificado            | STOP / Turn off                         | ToU                                                  |
| Teams / email propio                            | Solo anunciado                   | —             | —                      | —                   | —                   | —                              | —                                       | —                                                    |
| API / Apps SDK / MCP entrante                   | No encontrado                    | No encontrado | No encontrado          | No encontrado       | No                  | —                              | —                                       | —                                                    |
| Compliance API (Enterprise)                     | No                               | Export        | Sí (30 días)           | No                  | No                  | Admin key                      | —                                       | Admin API                                            |

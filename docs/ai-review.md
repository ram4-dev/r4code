# Review de agentes en el CI

Cada PR que no es draft recibe dos reviews de agentes, cada una con su workflow y su check:

- `Claude review` (`.github/workflows/claude-review.yml`, check `Claude / review`): Claude Code. Es el check requerido del ruleset de `main`, así que una PR solo se mergea con una review de Claude sobre su commit head. Es independiente del desarrollo: arranca sin contexto, solo con el diff, el texto de la PR y el repo, y usa la cuenta del usuario `reviewer`, no la sesión de ningún agente.
- `Gemini review` (`.github/workflows/gemini-review.yml`, check `Gemini / review`): Gemini a través de la CLI de Antigravity (`agy`). Es informativa: dejó de ser requerida porque la cuota semanal de Gemini de la cuenta se agotó hasta el 13 de diciembre de 2026. Mientras tanto falla sin bloquear, y vuelve a revisar sola cuando la cuota se renueva.

Los admins del repo pueden saltear el ruleset.

Los dos workflows llaman a `.github/workflows/agent-review.yml`, que tiene el prompt, el control de credenciales y la publicación. Esas piezas viven en `.github/workflows/` para que solo un cambio ahí pueda modificarlas. Cada review deja su comentario en la PR, que dice el modelo usado y se actualiza en cada push. Los hallazgos son orientativos.

Editar el título o el cuerpo de una PR ready no la bloquea ni gasta una review: el run de `edited` sin cambio de base solo confirma, con un job en un runner hosted, que el comentario de review del head ya existe (y lo espera si la review sigue corriendo), y publica `Claude / review` como cualquier otro run. No se saltea el job: un run salteado que fuera el más nuevo dejaba el check requerido sin estado y la PR en BLOCKED. Cambiar la base sí vuelve a correr la review completa.

El draft se decide con el payload del evento y el estado vivo de la PR, no con uno solo. Al pasar una PR de draft a ready, GitHub puede procesar después el `edited` de una edición del cuerpo hecha mientras era draft, con `draft=true` viejo: si el caller lo salteara, ese run salteado quedaría como el más nuevo del head y el ruleset dejaría el check requerido sin estado. Por eso los callers nunca se saltean: `agent-review.yml` lee el estado vivo de la PR (`gh api repos/<repo>/pulls/<n> --jq .draft`) en el primer paso y toma la PR como draft solo si tanto el payload como el estado vivo dicen draft. Si es draft, el job falla sin revisar (`draft: la review se hace al pasar a ready`), no da success: un draft no se puede mergear, y un success dejaría el check requerido en verde sin review si el paso a ready no creara un run; al pasar a ready, `ready_for_review` dispara la review. Si no es draft, corre la review completa o, si el evento es una edición sin cambio de base, la rama `EDIT_ONLY`, que espera la review del head y falla si no aparece. Un run de `ready_for_review` se revisa aunque la lectura viva devuelva un valor viejo, y un `edited` viejo con payload `draft=true` sobre una PR ready entra en `EDIT_ONLY`.

El último run de draft deja el check en fallo, no en success. Si el paso a ready no crea ningún run (por ejemplo, un evento perdido o un ready hecho con `GITHUB_TOKEN`, que no dispara workflows) o mientras tarda en arrancar la suite nueva, el último check del head sigue en fallo o sin estado, y el ruleset bloquea el merge; un evento de la etapa draft que llegue tarde con el payload y la lectura viva viejos también falla. Un success solo sale de una review completa o de un `EDIT_ONLY` que encontró el comentario del head. Igual, antes de mergear se lee el comentario `<!-- ai-review:claude -->` del HEAD (`<!-- ai-review-sha:<sha> -->`): sin ese comentario, no se mergea, aunque `Claude / review` figure en success.

Si una review falló, volvé a correr su workflow desde la PR. Una PR abierta antes de que un workflow llegara a `main` no tiene un run para volver a correr: cerrala y reabrila. El evento `reopened` corre los workflows del merge ref de la PR, que ya incluye `main`, sin mergear `main` en su rama.

Las PRs desde forks no reciben review y el check falla: solo se mergean con bypass de un admin.

## Dónde corre

En el runner self-hosted `oracle-agents-review-r4code` (label `ai-review`), un servicio systemd en `oracle-agents` con el usuario `reviewer`. Ese usuario no tiene sudo. El mismo usuario corre otro runner, de otro repo, en `~/actions-runner`; el de R4Code está en `~/actions-runner-r4code`. Las CLIs usan cuentas de ese usuario, no API keys:

- Claude Code (`~/.npm-global/bin/claude`) usa un token de larga duración de `claude setup-token`, guardado en `~/.config/claude-review/oauth-token` (modo 600). El workflow lo pasa como `CLAUDE_CODE_OAUTH_TOKEN`.
- `agy` (`~/.local/bin/agy`, CLI de Antigravity) usa la sesión de Google iniciada en `~/.gemini/antigravity-cli/`.

El repo es público. Por eso el job no corre en PRs desde forks y el repo pide aprobación antes de correr workflows de cualquier colaborador externo (`approval_policy: all_external_contributors`). No lo bajes: un fork podría apuntar su propio workflow a este runner.

## Mantenimiento

- Renovar el token de Claude Code: `ssh -t oracle-agents sudo -u reviewer -i claude setup-token`, y guardar el token que imprime con `sudo -u reviewer -i bash -c 'umask 077; mkdir -p ~/.config/claude-review; cat > ~/.config/claude-review/oauth-token'` (pegarlo y Ctrl-D).
- Volver a iniciar sesión en agy: `ssh -t oracle-agents sudo -u reviewer -i agy`.
- Actualizar las CLIs: `sudo -u reviewer -i npm i -g @anthropic-ai/claude-code` y `sudo -u reviewer -i agy update`.
- Estado del runner: `sudo systemctl status actions.runner.ram4-dev-r4code.oracle-agents-review-r4code`.
- Modelos: Claude usa Opus y Gemini `gemini-4-neon-high`; el título de cada comentario dice cuál se usó. Para cambiarlos, usá las variables del repo `CLAUDE_REVIEW_MODEL` y `GEMINI_REVIEW_MODEL`. `sudo -u reviewer -i agy models` lista los de Gemini.

## Aislamiento de los agentes

Claude Code arranca en un directorio vacío fuera del checkout, sin `--add-dir`, así que no carga `.claude/` (settings, hooks, skills), `CLAUDE.md` ni `.mcp.json` de la PR. Solo tiene las herramientas `Read`, `Grep` y `Glob`, con permiso únicamente dentro del checkout (`--permission-mode dontAsk` rechaza el resto), sin servidores MCP (`--strict-mcp-config`) y sin guardar la sesión.

`agy` carga las personalizaciones de su workspace (`.agents/`, `.agent/`, `_agents/`, `_agent/`: hooks, servidores MCP, plugins, reglas) y corre sus hooks y servidores MCP antes del primer turno, sin pasar por las reglas de permisos. El workspace es el directorio actual, el repo git que lo contiene y cada `--add-dir`. Una PR del mismo repo podría así correr código como `reviewer` sin tocar `.github/workflows/`. Por eso el workflow corre `agy` desde un directorio vacío fuera del checkout, sin `--add-dir`, y el agente lee la PR por ruta absoluta. No muevas el directorio de trabajo de `agy` dentro del checkout.

En modo headless, `agy` rechaza cualquier permiso que no esté permitido en `--settings` y termina con código 0 sin salida. El workflow permite solo `read_file`, niega escribir, correr comandos, leer URLs y MCP, y falla si la respuesta llega vacía.

## Credenciales en la respuesta

`agy` no puede escribir archivos ni correr comandos, pero puede leer `/home/reviewer`, donde están las sesiones de cuenta y las credenciales de los runners. Claude Code solo puede leer el checkout, pero conviene no depender de una sola barrera. Una inyección de prompt en una PR podría pedirle a un agente que cite alguna. Por eso, antes de mostrar la salida de un agente en el log o de publicarla, el workflow busca en la respuesta cualquier token de esos archivos, o cualquier fragmento de 16 caracteres de uno, también después de quitar espacios y puntuación. Si encuentra uno, no publica la review y el job falla. Un token codificado (por ejemplo en base64) pasaría el control: reduce la fuga, no es un límite de seguridad.

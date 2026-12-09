# Review de agentes en el CI

Cada PR que no es draft recibe una review de Gemini a través de la CLI de Antigravity (`agy`): workflow `Gemini review` (`.github/workflows/gemini-review.yml`), check `Gemini / review`. Es un check requerido del ruleset de `main`, así que una PR solo se mergea con una review de Gemini sobre su commit head. Los admins del repo pueden saltear el ruleset.

`gemini-review.yml` llama a `.github/workflows/agent-review.yml`, que tiene el prompt, el control de credenciales y la publicación. Esas piezas viven en `.github/workflows/` para que solo un cambio ahí pueda modificarlas. La review deja un comentario en la PR, que dice el modelo usado y se actualiza en cada push. Los hallazgos son orientativos.

Si la review falló, volvé a correr el workflow `Gemini review` desde la PR. Una PR abierta antes de que el workflow llegara a `main` no tiene un run para volver a correr: cerrala y reabrila. El evento `reopened` corre los workflows del merge ref de la PR, que ya incluye `main`, sin mergear `main` en su rama.

Las PRs desde forks no reciben review y el check falla: solo se mergean con bypass de un admin.

## Dónde corre

En el runner self-hosted `oracle-agents-review-r4code` (label `ai-review`), un servicio systemd en `oracle-agents` con el usuario `reviewer`. Ese usuario no tiene sudo. El mismo usuario corre otro runner, de otro repo, en `~/actions-runner`; el de R4Code está en `~/actions-runner-r4code`. `agy` (`~/.local/bin/agy`, CLI de Antigravity) usa la sesión de Google iniciada en `~/.gemini/antigravity-cli/`, no una API key.

El repo es público. Por eso el job no corre en PRs desde forks y el repo pide aprobación antes de correr workflows de cualquier colaborador externo (`approval_policy: all_external_contributors`). No lo bajes: un fork podría apuntar su propio workflow a este runner.

## Mantenimiento

- Volver a iniciar sesión: `ssh -t oracle-agents sudo -u reviewer -i agy`.
- Actualizar la CLI: `sudo -u reviewer -i agy update`.
- Estado del runner: `sudo systemctl status actions.runner.ram4-dev-r4code.oracle-agents-review-r4code`.
- Modelo: `gemini-4-neon-high`; el título del comentario dice cuál se usó. Para cambiarlo, usá la variable del repo `GEMINI_REVIEW_MODEL`. `sudo -u reviewer -i agy models` lista los disponibles.

## Aislamiento de agy

`agy` carga las personalizaciones de su workspace (`.agents/`, `.agent/`, `_agents/`, `_agent/`: hooks, servidores MCP, plugins, reglas) y corre sus hooks y servidores MCP antes del primer turno, sin pasar por las reglas de permisos. El workspace es el directorio actual, el repo git que lo contiene y cada `--add-dir`. Una PR del mismo repo podría así correr código como `reviewer` sin tocar `.github/workflows/`. Por eso el workflow corre `agy` desde un directorio vacío fuera del checkout, sin `--add-dir`, y el agente lee la PR por ruta absoluta. No muevas el directorio de trabajo de `agy` dentro del checkout.

En modo headless, `agy` rechaza cualquier permiso que no esté permitido en `--settings` y termina con código 0 sin salida. El workflow permite solo `read_file`, niega escribir, correr comandos, leer URLs y MCP, y falla si la respuesta llega vacía.

## Credenciales en la respuesta

`agy` no puede escribir archivos ni correr comandos, pero puede leer `/home/reviewer`, donde están las sesiones de cuenta y las credenciales de los runners. Una inyección de prompt en una PR podría pedirle que cite alguna. Por eso, antes de mostrar la salida del agente en el log o de publicarla, el workflow busca en la respuesta cualquier token de esos archivos, o cualquier fragmento de 16 caracteres de uno, también después de quitar espacios y puntuación. Si encuentra uno, no publica la review y el job falla. Un token codificado (por ejemplo en base64) pasaría el control: reduce la fuga, no es un límite de seguridad.

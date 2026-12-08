# Review de agentes en el CI

Cada PR que no es draft recibe una review de Gemini a través de la CLI de Antigravity (`agy`): workflow `Gemini review` (`.github/workflows/gemini-review.yml`), check `Gemini / review`. Es un check requerido del ruleset de `main`, así que una PR solo se mergea con una review de Gemini sobre su commit head. Los admins del repo pueden saltear el ruleset.

También recibe una review informativa de Codex: workflow `Codex review` (`.github/workflows/codex-review.yml`), check `Codex / review`, que no bloquea el merge.

Los dos workflows llaman a `.github/workflows/agent-review.yml`, que tiene el prompt, el control de credenciales y la publicación. Esas piezas viven en `.github/workflows/` para que solo un cambio ahí pueda modificarlas. Cada review deja su comentario en la PR, que dice el modelo usado y se actualiza en cada push. Los hallazgos son orientativos.

Si la review de Gemini falló, volvé a correr el workflow `Gemini review` desde la PR. Una PR abierta antes de que los workflows llegaran a `main` no tiene un run para volver a correr: cerrala y reabrila. El evento `reopened` corre los workflows del merge ref de la PR, que ya incluye `main`, sin mergear `main` en su rama.

Las PRs desde forks no reciben review y el check falla: solo se mergean con bypass de un admin.

## Dónde corre

En el runner self-hosted `oracle-agents-review-r4code` (label `ai-review`), un servicio systemd en `oracle-agents` con el usuario `reviewer`. Ese usuario no tiene sudo. El mismo usuario corre otro runner, de otro repo, en `~/actions-runner`; el de R4Code está en `~/actions-runner-r4code`. Las CLIs usan las sesiones de cuenta iniciadas ahí, no API keys:

- Gemini: `~/.local/bin/agy` (CLI de Antigravity), con la sesión de Google en `~/.gemini/antigravity-cli/`.
- Codex: `~/.npm-global/bin/codex`, con la sesión de ChatGPT en `~/.codex/auth.json`.

El repo es público. Por eso el job no corre en PRs desde forks y el repo pide aprobación antes de correr workflows de cualquier colaborador externo (`approval_policy: all_external_contributors`). No lo bajes: un fork podría apuntar su propio workflow a este runner.

## Mantenimiento

- Volver a iniciar sesión: `ssh -t oracle-agents sudo -u reviewer -i agy` y `ssh -t oracle-agents sudo -u reviewer -i codex login --device-auth`.
- Actualizar las CLIs: `sudo -u reviewer -i agy update` y `sudo -u reviewer -i npm i -g @openai/codex`.
- Estado del runner: `sudo systemctl status actions.runner.ram4-dev-r4code.oracle-agents-review-r4code`.
- Modelos: Gemini usa `gemini-4-neon-high` y Codex el de su CLI; el título de cada comentario dice cuál se usó. Para cambiarlos, usá las variables del repo `GEMINI_REVIEW_MODEL` y `CODEX_REVIEW_MODEL`. `sudo -u reviewer -i agy models` lista los de Gemini.

## Credenciales en la respuesta

Codex corre en su sandbox de solo lectura y `agy` no puede escribir archivos ni correr comandos, pero ninguno de los dos tiene prohibido leer `/home/reviewer`, donde están las sesiones y las credenciales de los runners. Una inyección de prompt en una PR podría pedirle a un agente que cite alguna. Por eso, antes de mostrar la salida de un agente en el log o de publicarla, el workflow busca en la respuesta cualquier token de esos archivos, o cualquier fragmento de 16 caracteres de uno, también después de quitar espacios y puntuación. Si encuentra uno, no publica la review y el job falla. Un token codificado (por ejemplo en base64) pasaría el control: reduce la fuga, no es un límite de seguridad.

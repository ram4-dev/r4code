---
type: research
issue: 4
questions: [6, 7]
---

# Research: convenciones de registro de ensayos y entorno de prueba disponible

## Summary

- No hay en el repo un formato ni carpeta para resultados de ensayos. `docs/r4code/` contiene solo `plan.md`. El plan pide "una decisión escrita de capacidad" por prototipo, sin decir dónde.
- El git log no registra ensayos ni investigaciones previas de este tipo. Solo hay "prototype/audit" en commits de código sin relación (mobile:audit, trial port de mobile-nitro) y el commit base `2828cd336`.
- Pruebas reproducibles: escenarios `scripts/scenarios/*.e2e.ts` con `scenarios:prove`; la evidencia de PR va en la sección Verification, no se commitea.
- No hay conector a chat externo (Telegram, Slack, Grok Bot, dots) en server, contracts ni client-runtime. El único modelo de "vínculo" es peer link entre entornos T3.
- Estado aislado: `T3CODE_DEV_SEED=0`, `.t3` del worktree (aún no existe), skill `test-t3-app`, credencial dev reutilizable (requiere `T3CODE_DEV_AUTH_TOKEN` en `.env`), perfiles de navegador por partición.
- No se encontraron cuentas de ensayo de ChatGPT/Grok registradas; no se leyó ningún secreto.

## Detailed Findings

### Pregunta 6 - Dónde y cómo se registran resultados

- `docs/r4code/` solo tiene `plan.md` (`git log -- docs/r4code`: `94ff6b42f` lo crea, `c26685050` lo edita).
- El plan define el ensayo G1/D1 y la salida esperada: `docs/r4code/plan.md:75-81`. La tabla de etapas dice "Identidad, ida y vuelta, alcance de historial y soporte de llamada documentados por cuenta" (`plan.md:17`) y que cada prototipo "termina con una decisión escrita de capacidad" (`plan.md:9`). No fija ubicación ni plantilla.
- El ticket pide "matriz de capacidades, entorno probado y veredicto por operación" adjunta (`.humanlayer/tasks/issue-4-d1-dot-proxy/ticket.md`, Aceptación y evidencia). `.humanlayer/` está sin trackear (`git status`: `?? .humanlayer/`); `.gitignore:18` ignora `.t3`, no `.humanlayer`.
- `AGENTS.md` (sección Documentation y Plans and work artifacts): `docs/internals/` es para decisiones arquitectónicas, no se documentan features ni notas de PR; no se commitean planes, notas de investigación ni scratch de agentes; el registro activo va en la issue de GitHub y el PR es el registro de implementación.
- `docs/issue-workflow.md:11-16`: en "probar la PR" se indica SHA, criterio, comando y resultado; "UI" separa las pruebas pendientes de micrófono, notch, suspensión y cuentas externas; "prohibido" incluye publicar credenciales o transcripciones privadas y consumir cuentas personales sin autorización para el ensayo.
- Pruebas: `docs/internals/15_testing.md:5-16` ("Proof is not a permanent test": la prueba se registra en Verification del PR; un test nuevo solo si pasa el keep bar). Escenarios: `15_testing.md:48-60` (`vp run scenarios`, `vp run scenarios:prove`, un test por archivo, agente `Replay (dev)`; no cubren shell/IPC de desktop, comportamiento específico de proveedor ni tiempos).
- Scripts descartables: no hay carpeta dedicada. `scripts/` contiene herramientas de repo; `evals/` (con `evals/README.md:20`, `runs/` en gitignore) es para texto de cara al modelo. No encontrado un directorio de scripts de ensayo.
- Historial git: `git log --grep` por ensayo/research/spike/investig/audit/prototype no devuelve ensayos registrados. Coincidencias solo en `faa07394b` (trial port mobile-nitro), `fd108784c`/`236e90e69` (mobile:audit), `3993cfa15` (SECURITY.md), `2828cd336` (base auditada). No existen docs de ensayos previos en `docs/`.
- Conectores/vínculos: búsqueda de telegram|slack|discord|whatsapp|imessage|grok bot en `apps/server/src`, `packages/contracts/src`, `packages/client-runtime/src`, `apps/web/src` solo da coincidencias incidentales (fixtures, textos); no hay conector. Sí existe el modelo de peer link entre entornos: `docs/internals/05_remote.md:24`, `apps/server/src/peer/PeerLinks.ts`, `packages/client-runtime/src/state/peerLinks.ts:1-40` (`PeerLinkSummary`, `PeerLinkThreadInput`). No es un vínculo a cuenta remota de terceros. La tabla "Enviar a un bot externo" del plan (`plan.md:44`) describe un diseño futuro (vínculo local privado, bandeja de salida), no código existente.
- Skill de Grok referenciada por el plan: `tooling/pstack/skills/make-bot-ui/SKILL.md:1-12` (webhook de rutina, clave de remitente en servidor). No hay skill equivalente para dots.
- Conexión MCP externa y navegador embebido están en los módulos de las preguntas 4 y 5 (fuera de este documento).

### Pregunta 7 - Estado de prueba aislado en este host

- Skill `test-t3-app`: `.agents/skills/test-t3-app/SKILL.md:13-22` (reusar `vp run dev` del task, estado en `.t3` del worktree, nunca `~/.t3/userdata`, no fijar `VITE_*`), `:24-35` (proveedor gratuito `Replay (dev)`; para proveedor real, el modelo más barato), `:37-48` (Browser panel con `preview_open`/`preview_navigate`, URL de pairing; `node apps/server/src/bin.ts pair` para otra). Referencia SQLite en `.agents/skills/test-t3-app/references/sqlite-fixtures.md:1-12`. Existe copia/enlace en `.claude/skills` (`ls .claude/skills` lista `test-t3-app`, `test-t3-mobile`).
- Estado del worktree: `.t3` no existe todavía en este worktree (`ls .t3`: no such file). Los worktrees enlazados usan `<worktree>/.t3/userdata` y se siembran al primer arranque desde una copia de solo lectura de `~/.t3/userdata/statev2.sqlite` si pesa <=500 MiB (`docs/operations/00_development.md:43`; `scripts/dev-runner.ts:693,1069-1071`).
- `T3CODE_DEV_SEED=0` o `--no-seed` omite el sembrado. `docs/issue-workflow.md:11` lo fija para este repo ("Usar estado de prueba aislado con `T3CODE_DEV_SEED=0`").
- Credencial dev reutilizable: `docs/operations/00_development.md:52-61` y `docs/internals/04_environment-auth.md:135-143`. Requiere `T3CODE_DEV_AUTH_TOKEN` en el `.env` gitignored del checkout principal; ignorada por desktop y servidores no dev. No se verificó si está definida (no se leyó `.env`).
- Perfil de navegador de preview: particiones `persist:t3code-preview-` y marcador `profile-` con hash (`apps/desktop/src/preview/BrowserSession.ts:24-29,698`); las efímeras usan `t3code-preview-ephemeral-` (`:25-26`). Perfiles separados y "Default browser profile" documentados en `docs/user/browser.md:16`; ajuste en `packages/contracts/src/settings.ts` y `packages/contracts/src/preview.ts`. Si existe un perfil dedicado a ensayos en este host: no encontrado (dato de runtime en Desktop, no leído).
- Nombres presentes en `~/.t3/userdata` (solo listado): `secrets`, `settings.json`, `statev2.sqlite`, `server-browser` (contiene `reported-profiles.json`), `provider-processes`, `relay-clients`, `logs`, entre otros. No se leyó contenido.
- Cuentas de ensayo de ChatGPT/dots: no encontrado en el repo ni en docs. `docs/issue-workflow.md:16` exige autorización para consumir cuentas personales.

## Code References

- `docs/r4code/plan.md:9,17,44,75-81`
- `docs/issue-workflow.md:11,16`
- `docs/internals/15_testing.md:5-16,48-60`
- `docs/operations/00_development.md:43,52-61`
- `docs/internals/04_environment-auth.md:135-143`
- `docs/internals/05_remote.md:24`
- `.agents/skills/test-t3-app/SKILL.md:13-48`
- `.agents/skills/test-t3-app/references/sqlite-fixtures.md:1-12`
- `scripts/dev-runner.ts:693,1069-1071`
- `apps/desktop/src/preview/BrowserSession.ts:24-29,698`
- `packages/client-runtime/src/state/peerLinks.ts:1-40`
- `tooling/pstack/skills/make-bot-ui/SKILL.md:1-12`

## Open Questions

- ¿Dónde debe vivir la decisión escrita de capacidad? El plan la exige sin ubicación y AGENTS.md prohíbe commitear notas de investigación.
- ¿Está definido `T3CODE_DEV_AUTH_TOKEN` en el `.env` del checkout principal? No se leyó.
- ¿Existe un perfil de preview dedicado con sesión iniciada en ChatGPT en el Desktop de este host?
- ¿Hay una cuenta de ensayo de ChatGPT con un dot y autorización del dueño para usarla?
- ¿`.claude/skills` es copia o enlace de `.agents/skills`? (no verificado)

---
type: research-questions
task: issue-1-instalacion-paralela
---

# Preguntas de research

Base de referencia (sin el commit WIP): worktree de solo lectura en `/home/agents/.t3/worktrees/r4code/issue1-base-a8860fa` (commit `a8860fa47`, igual a main del fork). Rama de trabajo: este worktree, HEAD incluye el commit `b0b4bb2ea`.

## Área A · Identidad del escritorio (base)

1. ¿Cómo determina `apps/desktop` su identidad: appId, productName, nombre del ejecutable, userData de Electron, directorio de estado/home (`~/.t3`), protocolo URL, lock de instancia única, broker de activación, nombre e instalación del shim de CLI, entrada .desktop / metainfo de Linux, instalador NSIS y bundle de macOS? ¿Qué variantes (dev, nightly, preview, stable) existen y cómo se derivan?
2. ¿Dónde están LICENSE, avisos de terceros, TRADEMARK.md y los assets de marca (íconos), y cómo se generan o empaquetan?

## Área B · Servidor y CLI (base)

3. ¿Cómo resuelven `apps/server` y la CLI su directorio base (variables como `T3CODE_HOME`, `~/.t3`, `userdata`, `secrets`, `statev2.sqlite`), el nombre del binario y del paquete npm? ¿Qué migraciones de datos o rutas heredadas existen?
4. ¿Cómo se instala y desinstala el servicio en segundo plano (nombres de unidad, rutas, launchd/systemd/Windows)?
5. ¿Cómo modela la autorización quién es dueño del entorno: emparejar/revocar dispositivos, roles en EnvironmentAuth/SessionStore, y qué operaciones administran la instalación (updates del servidor, servicio, pairing)?

## Área C · Actualizaciones, releases y dominios (base)

6. ¿Cómo funciona la actualización del escritorio (feed de electron-updater, owner/repo, canales) y la del servidor/CLI (docs/internals/07_server-updates.md)? ¿Qué workflows publican releases (desktop, CLI npm, AUR, deb/rpm), con qué nombres y repos fijos?
7. ¿Dónde están fijados dominios y servicios externos: app.t3.codes, relay/T3 Connect, telemetría, OAuth, bundle IDs móviles?
8. ¿Qué scripts permiten construir y correr localmente el escritorio y la CLI empaquetados (smoke-desktop-app, smoke-cli-archive, release-smoke) y medir su arranque?

## Área D · Commit b0b4bb2ea

9. ¿Qué cambia `b0b4bb2ea` respecto de su padre `8e1bc4c8d`, agrupado por área (renombres, íconos, rutas de datos, auth/installationOwner, distribution.ts, packaging/AUR, workflows, archivos borrados)? ¿Qué funcionalidades elimina? ¿Pasan typecheck y tests de los paquetes que toca en HEAD?

## Key Context Pointers

- `apps/desktop`, `apps/server`, `packaging/`, `scripts/`, `.github/workflows/`
- docs/internals/07_server-updates.md, docs/internals/04_environment-auth.md, docs/user/background-service.md, docs/operations/00_development.md
- TRADEMARK.md, LICENSE
- Comandos: PATH con `$HOME/.local/share/r4code-toolchain/node_modules/.bin` primero; `pnpm exec vp test run <files>`, `pnpm exec vp run typecheck` dentro del paquete.

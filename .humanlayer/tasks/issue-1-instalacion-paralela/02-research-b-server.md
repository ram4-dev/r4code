---
type: research
task: issue-1-instalacion-paralela
area: B (preguntas 3, 4, 5)
base: /home/agents/.t3/worktrees/r4code/issue1-base-a8860fa (commit a8860fa47)
---

# Área B · Servidor y CLI (estado actual en a8860fa47)

Rutas relativas a la raíz del repo. Solo describe lo que existe hoy.

## 3. El directorio base es un único "T3 home" (`~/.t3` o `T3CODE_HOME`/`--base-dir`), y todo lo demás se deriva de él con nombres fijos

### Resolución del home

- `resolveBaseDir`: sin valor usa `join(HomeDirectory, ".t3")`; con valor expande `~` y resuelve a absoluto. `apps/server/src/os-jank.ts:290-308`.
- Precedencia en el servidor/CLI: flag `--base-dir` > env `T3CODE_HOME` > `bootstrap.t3Home` (FD de bootstrap del escritorio) > `~/.t3`. `apps/server/src/cli/config.ts:142`, `apps/server/src/cli/config.ts:331-346`. Descripción del flag: `apps/server/src/cli/config.ts:49`.
- Subdirectorio de estado: `userdata`, o `dev` cuando hay `VITE_DEV_SERVER_URL` y el home no es explícito. `apps/server/src/config.ts:145-153`.
- Worktrees de desarrollo usan `<worktree>/.t3` para no tocar el home real. `packages/shared/src/devHome.ts:1`, `packages/shared/src/devHome.ts:57-65`.
- Varios subcomandos de CLI repiten la lectura de `T3CODE_HOME` por su cuenta: `apps/server/src/cli/app.ts:195-238`, `apps/server/src/cli/pair.ts:290-297` (prueba variantes `userdata` y `dev`), `apps/server/src/cli/triage.ts:184`, `apps/server/src/cli/trace.ts:200`, `apps/server/src/cli/theme.ts:187`, `apps/server/src/cli/browser.ts:45-55,129`.
- El escritorio lee `T3CODE_HOME` (`apps/desktop/src/app/DesktopConfig.ts:40`) y lo filtra/reinyecta al lanzar el backend (`apps/desktop/src/backend/DesktopBackendConfiguration.ts:432,699,715,767`); detalle en Área A.

### Rutas derivadas (`deriveServerPaths`, `apps/server/src/config.ts:145-181`)

| Ruta                            | Valor                                                                                                                                                                                  |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| stateDir                        | `<home>/userdata` (o `<home>/dev`)                                                                                                                                                     |
| DB                              | `<stateDir>/statev2.sqlite`                                                                                                                                                            |
| secrets                         | `<stateDir>/secrets`                                                                                                                                                                   |
| settings / keybindings / themes | `<stateDir>/settings.json`, `keybindings.json`, `themes/`                                                                                                                              |
| attachments, browser-artifacts  | `<stateDir>/attachments`, `<stateDir>/browser-artifacts`                                                                                                                               |
| logs                            | `<stateDir>/logs` (`server.trace.ndjson`, `provider/events.log`, `terminals/`)                                                                                                         |
| ids                             | `<stateDir>/anonymous-id`, `<stateDir>/environment-id`                                                                                                                                 |
| runtime state del server        | `<stateDir>/server-runtime.json`                                                                                                                                                       |
| caches, worktrees, workflows    | `<home>/caches`, `<home>/worktrees`, `<home>/workflows`                                                                                                                                |
| runtime fijado (CLI standalone) | `<home>/runtime/versions/<version>/t3` (`apps/server/src/cloud/pinnedRuntime.ts:34,54-56`, `apps/server/src/cli/install.ts:38-49`)                                                     |
| servicio                        | `<home>/service.env`, `<home>/runtime/service-state.json`, locks en `<home>/runtime/` (`apps/server/src/cloud/serviceProtocol.ts:14-28`, `apps/server/src/serviceLauncher.ts:881-882`) |
| device helper SSH               | `~/.t3/device` fijo (`apps/server/src/device/sshDeviceScript.ts:39`)                                                                                                                   |

### Variables de entorno relevantes

| Variable                                                                                     | Uso                                                   | Cita                                                               |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------ |
| `T3CODE_HOME`                                                                                | home                                                  | `apps/server/src/cli/config.ts:142`                                |
| `T3CODE_INSTALL_BIN_DIR`                                                                     | dónde va el launcher `t3` (default `~/.local/bin`)    | `apps/server/src/cli/install.ts:76-80`, `scripts/install.sh:11-31` |
| `T3CODE_RELEASE_BASE_URL`                                                                    | base de descargas (default GitHub `pingdotgg/t3code`) | `scripts/install.sh:20-21`                                         |
| `T3CODE_PORT`, `T3CODE_HOST`, `T3CODE_MODE`, `T3CODE_NO_BROWSER`, `T3CODE_BOOTSTRAP_FD`, ... | config del server                                     | `apps/server/src/cli/config.ts:130-170`                            |
| `T3_BOOT_SERVICE_UNIT`, `T3_SERVICE_LAUNCHER_CONTEXT`                                        | identifican la unidad/lanzador                        | `apps/server/src/cloud/serviceProtocol.ts:14,19`                   |

### Binario y paquete npm

- Paquete npm `t3`, bin `t3 -> ./dist/bin.mjs`, repo `pingdotgg/t3code`. `apps/server/package.json:2-12`.
- Launcher instalado: `t3` / `t3.cmd` en `T3CODE_INSTALL_BIN_DIR`. `apps/server/src/cli/install.ts:76-80`. Scripts públicos: `scripts/install.sh`, `scripts/install.ps1` (servidos como `https://t3.codes/install.sh`, `scripts/install.sh:5`).
- Nombres de telemetría: `t3code-server`, namespace `t3code`. `apps/server/src/config.ts:128-133`.

### Migraciones y rutas heredadas

- V1 -> V2: si falta `statev2.sqlite` y existe `state.sqlite` en el mismo dir, se hace un snapshot del V1 en un worker y se publica con hard link; nunca pisa un V2 existente; limpia copias `.v2-import-*` abandonadas. `apps/server/src/persistence/initializeV2Database.ts:43-104`, llamado desde `apps/server/src/persistence/Sqlite.ts:148`. El V1 se conserva para rollback y para importación perezosa (`apps/server/src/persistence/Migrations/063_DropUnusedV1Projections.ts:4`, `.../OrchestrationV2/LegacyV1ImportState.ts`).
- `DatabaseMaintenance` lee registros solo-legado de `state.sqlite`. `apps/server/src/persistence/DatabaseMaintenance.ts:175-184`.
- Ids de migración de previews V2 (53/54) se reconcilian. `apps/server/src/persistence/reconcileV2PreviewMigration.ts`.
- Settings: migración de proveedores/source-control legados dentro de `settings.json`. `apps/server/src/serverSettings.ts:655-720,1063-1173`.
- Cookie de sesión heredada (nombre fijo) aceptada en modo web remoto. `apps/server/src/auth/utils.ts:46-53`.
- No encontrado: migración de un home distinto de `~/.t3` ni renombre de directorios de datos.

## 4. El servicio en segundo plano es una unidad por usuario con nombres fijos `t3code` / `com.t3tools.t3code.service`, administrada solo por la CLI

### Nombres y ubicaciones (`apps/server/src/cloud/bootService.ts:61-71,306-317`)

| Plataforma | Mecanismo           | Nombre                                                              | Archivo de definición                                                                                                 |
| ---------- | ------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Linux      | systemd `--user`    | `t3code.service`                                                    | `$XDG_CONFIG_HOME/systemd/user/` o `~/.config/systemd/user/` (o el dir que reporte systemd, `bootService.ts:595-624`) |
| macOS      | launchd LaunchAgent | label `com.t3tools.t3code.service`                                  | `~/Library/LaunchAgents/com.t3tools.t3code.service.plist`                                                             |
| Windows    | Task Scheduler      | `t3code-<DOMAIN>-<USER>` (`apps/server/src/serviceLauncher.ts:879`) | copia en `%LOCALAPPDATA%\t3code\t3code-task.xml`                                                                      |

- Log: `<logsDir>/boot-service.log` (`bootService.ts:67`). Estado: `<home>/runtime/service-state.json`.
- La unidad ejecuta `<home>/runtime/versions/<v>/t3 __service-launcher` (`bootService.ts:1047`) con `T3CODE_HOME`, opcional `T3CODE_INSTALL_BIN_DIR` y `T3_BOOT_SERVICE_UNIT` (`bootService.ts:104-149` systemd, `bootService.ts:154-210` plist, `renderBootServiceTask` en `bootService.ts:214`).
- El launcher exige `T3CODE_HOME` y lee `<home>/service.env`, ignorando variables gestionadas. `apps/server/src/serviceLauncher.ts:334-349,1662-1680`.
- Comandos del gestor: `systemctl --user daemon-reload/reset-failed/...`, `loginctl enable-linger`, `launchctl bootstrap gui/<uid>`, `schtasks /Create /XML`. `bootService.ts:320-340,442-449,1158-1230`, `serviceLauncher.ts:141-160`.
- Hay una sola unidad por usuario: si sirve otro home, la CLI se niega y pide `--base-dir` (`BootServiceOtherBaseDirError`, `apps/server/src/cli/service.ts:116-125`). `serverOwnership.ts` detecta un servicio de otra versión que sirva el mismo `userdata` (`apps/server/src/serverOwnership.ts:102-160`).

### Instalar / desinstalar

| Comando                                                                          | Qué hace                                                                                       | Cita                                               |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `t3 install`                                                                     | copia el runtime standalone como launcher `t3` (solo si corre desde `runtime/versions`)        | `apps/server/src/cli/install.ts:51-80,233`         |
| `t3 service install` / `update` / `restart` / `uninstall` / `status` / `protect` | gestiona la unidad vía `BootService`                                                           | `apps/server/src/cli/service.ts:246-493`           |
| `t3 uninstall [--yes]`                                                           | quita servicio (si sirve este home), launchers propios y `<home>/runtime`; conserva `userdata` | `apps/server/src/cli/uninstall.ts:163-197,199-328` |

- Docs de usuario: `docs/user/background-service.md:5-45`.
- No encontrado: RPC/contrato para instalar o quitar el servicio desde web/móvil; el escritorio no llama a `systemctl/launchctl/schtasks` para este servicio (solo aparece en `apps/desktop/src/shell/DesktopShellEnvironment.ts`, sin relación con la unidad).

## 5. No existe un rol "dueño": la autorización es por scopes de sesión; la administración de la instalación se protege con el acceso de usuario del SO

### Modelo

- Scopes en `packages/contracts/src/auth.ts:30-69`. Conjuntos: `AuthStandardClientScopes` (`auth.ts:156-173`) y `AuthAdministrativeClientScopes` = estándar + `relay:configure` (`auth.ts:175-178`). No hay rol owner/admin/guest en `SessionStore`; las sesiones guardan `subject` + `scopes` (`apps/server/src/auth/SessionStore.ts:52-63,497-515`).
- Quién recibe administrativo: bootstrap del escritorio (`apps/server/src/auth/PairingGrantStore.ts:414-419,536-540`) y el token de dev reutilizable (`SessionStore.ts:583-588`). Pairing y `t3 auth session issue` usan estándar por defecto (`PairingGrantStore.ts:493,516`, `apps/server/src/cli/auth.ts:105,295`, `apps/server/src/cli/pair.ts:533`).
- Política por modo: `desktop-managed-local`, `loopback-browser`, `remote-reachable`; `serverUpdateScope = environment:maintain`. `apps/server/src/auth/EnvironmentAuthPolicy.ts:21-55`.
- Principios: solo se delega estrechando; `access:write` entrega lo que tiene y revoca cualquier cosa; el grant por defecto incluye gestión porque `terminal:operate` ya equivale a ejecutar como el usuario del SO. `docs/internals/04_environment-auth.md:8-42`.
- Chequeo por RPC: tabla de método -> scope en `apps/server/src/auth/RpcAuthorization.ts`; por HTTP: `requireEnvironmentScope` en `apps/server/src/auth/http.ts:243-251`.

### Operaciones de administración y su chequeo actual

| Operación                                                      | Superficie | Chequeo                                                                          | Cita                                                                                                     |
| -------------------------------------------------------------- | ---------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Actualizar servidor (`server.updateServer`, `...WithProgress`) | RPC        | `environment:maintain`                                                           | `apps/server/src/auth/RpcAuthorization.ts:98-99`                                                         |
| Confirmar update del escritorio (`server.commitDesktopUpdate`) | RPC        | `environment:maintain`                                                           | `RpcAuthorization.ts:100`                                                                                |
| Señal a proceso (`server.signalProcess`)                       | RPC        | `environment:maintain`                                                           | `RpcAuthorization.ts:144`                                                                                |
| Crear link de pairing (`POST /api/auth/pairing-token`)         | HTTP       | `access:write` + tener cada scope delegado                                       | `apps/server/src/auth/http.ts:499-528`, `packages/contracts/src/environmentHttp.ts:631`                  |
| Revocar link / cliente / otros clientes                        | HTTP       | `access:write`                                                                   | `http.ts:530-563,593-610`, `environmentHttp.ts:639-671`                                                  |
| Aprobar / revocar dispositivo T3 Connect                       | HTTP       | `access:write`                                                                   | `http.ts:565-591`, `environmentHttp.ts:655-663`                                                          |
| Ver accesos (`subscribeAuthAccess`)                            | RPC        | `access:read`                                                                    | `RpcAuthorization.ts:267`                                                                                |
| Configurar relay / link proof                                  | HTTP       | `relay:configure`                                                                | `apps/server/src/cloud/http.ts:118-128`                                                                  |
| `t3 auth pairing                                               | session    | connect-device ...`                                                              | CLI                                                                                                      | acceso al home (OS); si hay server vivo, emite sesión efímera `cli` de 2 min con `access:write` y llama al HTTP | `apps/server/src/cli/auth.ts:33-61`, `apps/server/src/cli/runningServer.ts:42-60,91-120` |
| `t3 pair`                                                      | CLI        | acceso al home (OS)                                                              | `apps/server/src/cli/pair.ts:531-604`                                                                    |
| `t3 service *`, `t3 install`, `t3 uninstall`, `t3 update`      | CLI        | solo usuario del SO (sin sesión); se niega bajo `sudo` como root a otro servicio | `apps/server/src/cli/service.ts:230-234`, `apps/server/src/cloud/bootService.ts:838-840` (rootUnderSudo) |
| Pairing con política sin clientes remotos                      | servidor   | rechazado; revoca clientes enlazados al arrancar                                 | `apps/server/src/auth/EnvironmentAuthAdmin.test.ts`                                                      |

- "Ownership" en el código es otra cosa: un lock de proceso sobre el home (`acquireServerOwnership`, `apps/server/src/serverOwnership.ts:211-237`), no un usuario dueño.
- No encontrado: concepto de `installationOwner` o dueño de entorno en la base.

## Testing patterns

Todos con `@effect/vitest` (`it.effect`, `it.layer`); servicios del SO/FS inyectados por layers, sin tocar el sistema real.

| Área             | Tests                                                                                                                                                                                                                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home / rutas     | `apps/server/src/cli/config.test.ts` (precedencia, ownership del home), `packages/shared/src/devHome.test.ts`, `apps/server/src/serverRuntimeState.test.ts`, `apps/server/src/environment/ServerEnvironment.test.ts`                                                                        |
| Migración V1->V2 | `apps/server/src/persistence/initializeV2Database.test.ts`, `reconcileV2PreviewMigration.test.ts`, `Migrations.test.ts`, `DatabaseMaintenance.test.ts`                                                                                                                                      |
| Servicio         | `apps/server/src/cloud/bootService.test.ts` (render de unit/plist/task, linger, multi-home), `apps/server/src/serviceLauncher.test.ts`, `apps/server/src/cloud/serviceLauncherClient.test.ts`, `apps/server/src/cloud/pinnedRuntime.test.ts`, `apps/server/src/cloud/selfUpdate.test.ts`    |
| CLI instalación  | `apps/server/src/cli/install.test.ts`, `uninstall.test.ts`, `service.test.ts`, `update.test.ts`                                                                                                                                                                                             |
| Auth             | `apps/server/src/auth/RpcAuthorization.test.ts`, `http.test.ts`, `EnvironmentAuth.test.ts`, `EnvironmentAuthAdmin.test.ts`, `EnvironmentAuthPolicy.test.ts`, `SessionStore.test.ts`, `PairingGrantStore.test.ts`, `packages/contracts/src/auth.test.ts`, `apps/server/src/cli/pair.test.ts` |

Cómo correrlos (no ejecutado aquí: el worktree base no tiene `node_modules`):

```
export PATH="$HOME/.local/share/r4code-toolchain/node_modules/.bin:$PATH"
cd apps/server && pnpm exec vp test run src/cloud/bootService.test.ts src/cli/uninstall.test.ts src/auth/RpcAuthorization.test.ts
cd packages/shared && pnpm exec vp test run src/devHome.test.ts
```

# Research D · Qué cambia `b0b4bb2ea` respecto de `8e1bc4c8d`

Pregunta 9 de `01-research-questions-instalacion.md`. Solo descripción del estado actual.
Logs: `/tmp/claude-1001/-home-agents--t3-worktrees-r4code-agent-issue-1-f1-instal-67205905eec91a07/e917b8d0-c021-4ba0-aa0b-d3cd5906352a/scratchpad/` (`full.diff`, `namestatus.txt`, `tc_*.log`, `test_*.log`, `gh_*.log`).

## El commit es un rebrand T3 Code → R4Code de 418 archivos (+7145 / −9000)

`git diff --name-status -M 8e1bc4c8d b0b4bb2ea`: 403 modificados, 5 agregados, 6 borrados, 4 renombrados.

| Área                                                                    | Archivos |
| ----------------------------------------------------------------------- | -------- |
| apps/web (incluye 11 `i18n/translations/*.json`, 6 íconos en `public/`) | 142      |
| apps/desktop                                                            | 115      |
| apps/server                                                             | 92       |
| scripts                                                                 | 25       |
| packages/shared                                                         | 18       |
| .github                                                                 | 10       |
| packages/contracts                                                      | 4        |
| packaging, packages/ssh, assets                                         | 3 c/u    |
| package.json, README.md, .gitignore                                     | 1 c/u    |

No tocados: `apps/mobile`, `apps/mobile-nitro`, `apps/marketing`, `packages/client-runtime`, `packages/provider-*`, `docs/` (solo `README.md` y `apps/server/README.md`, 1 línea cada uno: el ícono / nombre).

## Renombres de identificadores: valor viejo → nuevo

Conteo de archivos donde aparece el valor viejo en líneas `-` y el nuevo en líneas `+` (script awk sobre `full.diff`):

| Viejo                                                               | Nuevo                                        | Archivos (−/+)                                                                   |
| ------------------------------------------------------------------- | -------------------------------------------- | -------------------------------------------------------------------------------- |
| `T3 Code` (copy)                                                    | `R4Code`                                     | 244 / 250                                                                        |
| `t3code` (slugs, unidad, carpetas)                                  | `r4code`                                     | 73 / 202                                                                         |
| `T3CODE_*` (env vars, subset)                                       | `R4CODE_*`                                   | 86 / 87                                                                          |
| `T3CODE_HOME`                                                       | `R4CODE_HOME`                                | 64 / 65                                                                          |
| `"t3"` (nombre de paquete/CLI/filtro)                               | `"r4code"`                                   | 46 / 56                                                                          |
| `.t3/`, `~/.t3`                                                     | `.r4code`, `~/.r4code`                       | 20 / 68                                                                          |
| `pingdotgg/t3code`                                                  | `ram4-dev/r4code`                            | 19 / —                                                                           |
| `com.t3tools.t3code`                                                | `io.github.ram4dev.r4code`                   | 12 / 25                                                                          |
| `t3.codes`                                                          | (GitHub releases)                            | 12 / —                                                                           |
| `t3code-dev`                                                        | `r4code-dev`                                 | 12 / 12                                                                          |
| `t3_session` cookie                                                 | `r4code_session`                             | `apps/server/src/auth/utils.ts:15`                                               |
| paquete npm `t3` / bin `t3`                                         | `r4code`                                     | `apps/server/package.json` (name, bin, repo url)                                 |
| `--filter t3`                                                       | `--filter r4code`                            | `package.json`, `scripts/dev-runner.ts`, `scripts/check-changed.ts`, 4 workflows |
| unidad systemd `t3code`, label launchd `com.t3tools.t3code.service` | `r4code`, `io.github.ram4dev.r4code.service` | `apps/server/src/cloud/bootService.ts:61-65`                                     |
| npm registry `registry.npmjs.org/t3/`                               | `registry.npmjs.org/r4code/`                 | `apps/server/src/cloud/npmRelease.ts:66`                                         |
| productName `T3 Code (Beta)`                                        | `R4Code (Beta)`                              | `apps/desktop/package.json`                                                      |
| scheme `t3code://`                                                  | `r4code://`, `r4code-dev://`                 | `scripts/build-desktop-artifact.ts:2915,2966`                                    |
| WSL runtime `t3-*-linux-*`                                          | `r4code-*-linux-*`                           | `.github/workflows/release-desktop.yml`, `build-desktop-artifact.ts:3087`        |

Env vars renombradas (HEAD, no-test): `R4CODE_HOME`, `R4CODE_INSTALL_BIN_DIR`, `R4CODE_CHANNEL`, `R4CODE_VERSION`, `R4CODE_RELEASE_BASE_URL`, `R4CODE_NPM_LAUNCHER_PATH`, `R4CODE_INSTALL_DIR`, `R4CODE_CLI_PATH`, `R4CODE_MACOS_PROVISIONING_PROFILE`, `R4CODE_APPLE_TEAM_ID`, `R4CODE_CLERK_PASSKEY_RP_DOMAINS`, `R4CODE_DESKTOP_UPDATE_REPOSITORY`. Nuevas en workflows: `vars.R4CODE_PUBLISH_AUR`, `vars.R4CODE_APPLE_TEAM_ID`.
Siguen con prefijo viejo (no-test, apps/server+desktop+shared+scripts): `T3CODE_PORT`, `T3CODE_HOST`, `T3CODE_LAN`, `T3CODE_TELEMETRY_ENABLED`, `T3CODE_FEATURE_FLAGS`, `T3CODE_CLERK_PUBLISHABLE_KEY`, `T3CODE_RELAY_URL`, `T3CODE_MODE`, `T3CODE_DEV_SEED`, `T3CODE_OTLP_*`, `T3CODE_BUILD_CHANNEL__`, etc.

## `distribution.ts` centraliza seis constantes, pero lo usan solo 6 archivos

`packages/shared/src/distribution.ts:1-6`: `DISTRIBUTION_NAME="R4Code"`, `CLI_NAME="r4code"`, `HOME_DIRECTORY_NAME=".r4code"`, `HOME_ENV_VAR="R4CODE_HOME"`, `DESKTOP_APP_ID="io.github.ram4dev.r4code"`, `RELEASE_REPOSITORY="ram4-dev/r4code"`. Expuesto como subpath `@t3tools/shared/distribution` en `packages/shared/package.json`.

Consumidores: `apps/server/src/binCli.ts:1`, `apps/server/src/binMain.ts:1` (CLI_NAME), `apps/server/src/os-jank.ts:1,306` (home), `packages/shared/src/devHome.ts:3,66` (home de worktree), `scripts/build-desktop-artifact.ts:18` (CLI_NAME, DESKTOP_APP_ID, DISTRIBUTION_NAME, RELEASE_REPOSITORY; repo por defecto de updates en `:2739-2741`). `HOME_ENV_VAR` no tiene consumidores. El resto de los archivos usa literales (`apps/desktop/src/app/DesktopEnvironment.ts:233`, `DesktopStatePaths.ts:19`, `DesktopUserData.ts:11`, `scripts/install.sh:20-31`, `scripts/dev-runner.ts`).

Dos grafías del dueño: `ram4-dev` (repo GitHub, URLs, `RELEASE_REPOSITORY`) y `ram4dev` (app id `io.github.ram4dev.r4code`).

## Rutas de datos y home: `~/.r4code` y perfiles Electron `r4code`/`r4code-dev`

| Ruta                                   | Antes                                                                                      | Ahora                                                   | Evidencia                                                        |
| -------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------- | ---------------------------------------------------------------- |
| Home servidor                          | `~/.t3`                                                                                    | `~/.r4code`                                             | `apps/server/src/os-jank.ts:306`                                 |
| Home desktop                           | `~/.t3`                                                                                    | `~/.r4code`                                             | `apps/desktop/src/app/DesktopStatePaths.ts:19`                   |
| Home de worktree dev                   | `<wt>/.t3`                                                                                 | `<wt>/.r4code`                                          | `packages/shared/src/devHome.ts:66`, `.gitignore` (`+.r4code/`)  |
| Base live en dev-runner/migrate-dev-db | `~/.t3`                                                                                    | `~/.r4code`                                             | `scripts/dev-runner.ts`, `apps/server/scripts/migrate-dev-db.ts` |
| Perfil Electron (userData)             | `t3code-v2` / `t3code-dev`, con migración desde `T3 Code (Alpha)`/`T3 Code (Dev)`/`t3code` | `r4code` / `r4code-dev`, sin migración                  | `apps/desktop/src/app/DesktopUserData.ts:11`                     |
| Tarea Windows                          | `%LOCALAPPDATA%\t3code`                                                                    | `%LOCALAPPDATA%\r4code`                                 | `bootService.ts`                                                 |
| Instalador                             | `~/.t3`, repo pingdotgg                                                                    | `${R4CODE_HOME:-$HOME/.r4code}`, repo `ram4-dev/r4code` | `scripts/install.sh:5-31`, `scripts/install.ps1`                 |

`DesktopUserData.resolveUserDataPath` pasó de ~70 líneas (copiar `Local State` en Windows, preferir perfil legacy en dev, error tipado `DesktopUserDataInitializationError`) a un `path.join` (`DesktopUserData.ts:11`); `DesktopAppIdentity.ts` ya no requiere `FileSystem` y el tipo de error quedó en `Effect<string>`.

Siguen con `t3code` en carpetas de datos: `apps/desktop/src/compileCache.ts:16`, `snapShot/GnomeCaptureSetup.ts:68`, `snapShot/HyprlandSnapShot.ts:18`, `snapShot/KdeSnapShot.ts:27`; `scripts/setup-worktree.ts:13` sigue creando el marcador en `<wt>/.t3`.

## Auth: `environment:maintain` deja de ser scope estándar y se filtra por sujeto

Archivo nuevo `apps/server/src/auth/installationOwner.ts:1-15`: exporta `ADMINISTRATIVE_BOOTSTRAP_SUBJECT` y `installationScopes(subject, scopes)`, que devuelve los scopes intactos para `administrative-bootstrap`, `desktop-bootstrap`, `reusable-dev-token`, `reusable-dev-token-child`, y quita `AuthEnvironmentMaintainScope` para cualquier otro sujeto.

Consumidores:

- `apps/server/src/auth/SessionStore.ts:742-748` aplica el filtro al emitir sesiones.
- `apps/server/src/persistence/AuthSessions.ts:192` lo aplica al leer filas existentes (sesiones previas pierden el scope al cargarse).
- `apps/server/src/auth/EnvironmentAuth.ts:1,63` reexporta la constante (antes definida ahí).

Contratos (`packages/contracts/src/auth.ts`): `AuthGrantScope` excluye además `environment:maintain` (`:76-78`); se movió de `AuthStandardClientScopes` a `AuthAdministrativeClientScopes` (`:178`).
`packages/shared/src/authScopeOptions.ts:112-120`: `AUTH_SCOPE_OPTIONS` pasa a `as const satisfies`, y nuevo `PAIRING_SCOPE_OPTIONS` (sin maintain), usado en `apps/web/src/components/settings/AuthorizedClientsSettings.tsx:4,782`.
Tests nuevos: `SessionStore.test.ts` ("reserves install maintenance for owner sessions, including after an upgrade") y `packages/contracts/src/auth.test.ts` ("reserves installation maintenance for host bootstrap sessions").
Otros cambios de auth son copy/ids: cookie `r4code_session`, label `R4Code Desktop` (`apps/desktop/src/backend/DesktopLocalEnvironmentAuth.ts:114`), mensaje de `McpOAuth.ts` con `~/.r4code`.

## Íconos y assets: un set único `assets/r4code.*` reemplaza los sets por canal en desktop

- Nuevos: `assets/r4code.svg`, `assets/r4code-1024.png`, `assets/r4code.ico`. Binarios reemplazados en `apps/web/public/` (favicon .ico/16/32, apple-touch, icon-192/512); `manifest.webmanifest` → `R4Code`.
- `apps/desktop/src/app/DesktopAssets.ts:69`: dev/prod usan el mismo `r4code.ico`/`r4code-1024.png` (antes `assets/{dev,prod}/blueprint-*`/`black-*`).
- `scripts/build-desktop-artifact.ts:2768-2770`: mac/linux/windows usan `assets/r4code*`; ya no importa `BRAND_ASSET_PATHS`. `apps/desktop/scripts/electron-launcher.mjs:22` idem. `apps/web/src/components/T3AppIcon.tsx:1` importa `assets/r4code.svg`.
- `scripts/lib/brand-assets.ts`: se borró `WEB_ICON_SOURCE_PATHS_BY_BRAND`; los íconos web por marca ahora copian `apps/web/public/<file>` (parámetro `_brand` ignorado). `scripts/export-brand-icons.ts` sin `DEVELOPMENT_PUBLIC_ICON_OVERRIDES`.
- `assets/{dev,nightly,prod}/` siguen en el árbol y `apps/mobile/app.config.ts:42-65` sigue usando `BRAND_ASSET_PATHS`.
- Metainfo Linux renombrado a `apps/desktop/resources/linux/io.github.ram4dev.r4code.metainfo.xml` (referenciado en `build-desktop-artifact.ts:2986`).

## Packaging/AUR: paquetes `r4code-bin` / `r4code-nightly-bin` con versión y sha vacíos

- Renombres `packaging/aur/t3code-bin` → `r4code-bin`, `t3code-nightly-bin` → `r4code-nightly-bin`.
- `pkgver=0.0.0` / `0.0.0_nightly.19700101.0`, `sha256sums_*=()`, URLs `ram4-dev/r4code`, mantenedor original pasa a `# Contributor:`.
- Binario `/usr/bin/r4code-desktop` (antes `t3code` + symlink `t3-code-desktop`, que se elimina); nightly `r4code-nightly-desktop`. `provides`/`conflicts`=`r4code-desktop` en ambos (antes stable y nightly tenían nombres distintos).
- `.desktop`: `StartupWMClass=io.github.ram4dev.r4code`, `MimeType=x-scheme-handler/r4code`.
- `packaging/aur/scripts/release.sh`: repo, prefijos de asset `R4Code`/`R4Code-Nightly`, usuario git `r4code-ci`.
- `.github/workflows/publish-aur.yml`: corre solo si `github.repository == 'ram4-dev/r4code' && vars.R4CODE_PUBLISH_AUR == 'true'`, runner `ubuntu-24.04` (antes blacksmith).

## Workflows: `release.yml` pierde web, marketing, relay y Discord (−743 líneas)

Jobs antes (`git show 8e1bc4c8d:.github/workflows/release.yml`): resolve_commit, preflight, quality, test, test_web, test_server, **relay_public_config**, build_bundle, release, update_feed, publish_cli, publish_aur, **build_web, deploy_web, build_marketing, deploy_marketing**, finalize, **announce_discord**. En HEAD quedan 12 jobs (los no marcados).
Pasos borrados además: "Read production relay tracing config", upload/download/load relay tracing config, "Wait for nightly Android APK", "Write release notes", "Align package versions to release version", "Refresh release lockfile", "Alias channel", "Promote marketing site", anuncios Discord.

Otros workflows:

- `release-desktop.yml`: borra input `relay_client_tracing` y sus pasos, borra `T3CODE_TELEMETRY_CHANNEL` del build; inputs de firma pasan a `required: false`; timeouts 30/70 → 60/100 min; firma mac acepta perfil de aprovisionamiento opcional; `vars.R4CODE_APPLE_TEAM_ID`.
- `ci.yml`, `desktop-macos-preview.yml`, `mobile-showcase-screenshots.yml`: `--filter t3` → `r4code`. `desktop-macos-preview-publish.yml`: quita `relay_client_tracing: false`.
- `.github/scripts/relay-state-output.test.cjs` borrado (probaba la extracción del config de tracing en release.yml). `workflow-credentials.test.cjs` borra el test de tokens Vercel en build_web/build_marketing. `vercel-deployment-output.test.cjs` pasa de 3 a 1 paso (solo preview).
- `scripts/notify-discord-release.ts` y su test siguen en el árbol sin job que los invoque.

## Funcionalidades borradas: migración de localStorage V1 y de perfiles Electron

| Borrado                                                          | Qué hacía                                                                                                                                     |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/desktop/src/app/DesktopLegacyLocalStorage.ts` (105 líneas) | Servicio que leía el perfil V1 (`T3 Code (Alpha)`, `t3code`) sin abrirlo en Chromium, con marcador `v1-local-storage-imported`                |
| `apps/desktop/src/app/chromiumLocalStorage.ts` (435)             | Lector LevelDB de localStorage de Chromium sin lock                                                                                           |
| `apps/desktop/src/ipc/methods/legacyLocalStorage.ts` (29)        | IPC `desktop:take-legacy-local-storage` / `desktop:complete-legacy-local-storage`                                                             |
| `apps/desktop/src/legacyLocalStorageMerge.ts` + test             | Merge en `preload.ts` antes de que la app lea storage                                                                                         |
| Wiring                                                           | `main.ts` (layer), `DesktopApp.ts` (`load` previo a ventanas), `DesktopIpcHandlers.ts`, `ipc/channels.ts`, `preload.ts`, `DesktopApp.test.ts` |
| `DesktopUserData` migración de perfil                            | ver sección de rutas                                                                                                                          |

`git grep` en HEAD de `LegacyLocalStorage|legacyLocalStorage|chromiumLocalStorage|relay-state-output|DesktopUserDataInitializationError|DEVELOPMENT_PUBLIC_ICON_OVERRIDES`: sin resultados en código. No hay referencias colgadas a lo borrado. `DesktopUserData.test.ts:14` ahora verifica que los perfiles upstream (`t3code`, `t3code-v2`, `T3 Code (Alpha)`, `T3 Code (Dev)`) no se usan.

## Traducciones: 11 locales regenerados, 33 entradas por locale siguen con "T3 Code"

`apps/web/src/i18n/translations/*.json` (+4385/−4395). Conteo en HEAD "T3 Code"/"R4Code": en 33/133, de 31/119, ja 33/131, ko 33/132, pl 33/135, ru 33/135, zh 33/132, resto 33/133. Las entradas restantes vienen de fuentes no tocadas (p. ej. `packages/client-runtime/src/contractLabels.ts:78,84`, `packages/client-runtime/src/state/projectRemoval.ts:74,80`). Mobile y marketing sin cambios.

## Mezcla de nombres viejos/nuevos en HEAD

Archivos (fuera de md/traducciones) con "T3 Code": apps/server 163, apps/mobile 59, mobile-nitro 44, client-runtime 25, marketing 22, shared 16, contracts 14, provider-core 11, apps/desktop 5. Con `pingdotgg/t3code`: server 25, web 17, client-runtime 10. Ejemplos puntuales:

- `scripts/build-desktop-artifact.ts:1192`: "`T3CODE_CLERK_PUBLISHABLE_KEY or R4CODE_CLERK_PASSKEY_RP_DOMAINS`".
- `apps/server/src/persistence/DatabaseMaintenance.ts:41`: "Stop T3 Code server process…" (el test ya espera R4Code).
- `apps/desktop/src/app/DesktopAppIdentity.ts:19`: campo `t3codeCommitHash`; `DesktopObservability.ts:659` `service.namespace: "t3code"`.
- `apps/web/src/components/settings/MobileAppSettingsRow.tsx:20` y `.github/workflows/mobile-android-apk.yml:27`: `com.t3tools.t3code`.
- `apps/desktop/gnome-extension/captureService.js:2-3`, `snapShot/linuxCaptureSession.ts:20-21`: D-Bus `com.t3tools.*`.
- 246 archivos en `apps/server/src` declaran claves de servicio `("t3/...")` mientras el paquete se llama `r4code` (ver typecheck).
- Paquetes workspace siguen `@t3tools/*`; nombre de paquete servidor `r4code`.
- `scripts/build-desktop-artifact.test.ts:67` arma el runtime WSL con `${stem}/t3`; prefijos de tmp `t3-*` en tests.
- Docs (`docs/user/background-service.md`, `cli.md`, `docs/operations/00_development.md`, etc.) y AGENTS.md (`.t3/setup-running`) siguen con `~/.t3`/`T3CODE_HOME`.

## Typecheck en HEAD: falla solo `apps/server` (claves deterministas `t3/` vs `r4code/`)

`PATH="$HOME/.local/share/r4code-toolchain/node_modules/.bin:$PATH"; cd <pkg> && pnpm exec vp run typecheck`

| Paquete            | Exit  | Detalle                                                                                                                                                                                                                                                                   |
| ------------------ | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| packages/contracts | 0     | solo sugerencias `schemaClassMissingBrand`                                                                                                                                                                                                                                |
| packages/shared    | 0     |                                                                                                                                                                                                                                                                           |
| packages/ssh       | 0     |                                                                                                                                                                                                                                                                           |
| scripts            | 0     |                                                                                                                                                                                                                                                                           |
| apps/desktop       | 0     |                                                                                                                                                                                                                                                                           |
| apps/web           | 0     |                                                                                                                                                                                                                                                                           |
| apps/server        | **2** | 12 errores `TS377049 effect(deterministicKeys)` impresos, p. ej. `src/assets/AssetSigner.ts:11` espera `r4code/assets/AssetSigner`, tiene `t3/assets/AssetSigner`; el log termina tras 12 (`tc_apps_server.log`). Causa: `apps/server/package.json` name `t3` → `r4code`. |

## Tests de los archivos modificados: 11 fallos, todos por nombres no alineados

`cd <pkg> && pnpm exec vp test run <archivos de test modificados>` (lista en `tests.txt`, 119 archivos).

| Paquete               | Archivos        | Tests                    | Fallos                                                                                                                                                       |
| --------------------- | --------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| packages/contracts    | 1/1 ok          | 29 ok                    | 0                                                                                                                                                            |
| packages/shared       | 7/7 ok          | 33 ok, 1 skip            | 0                                                                                                                                                            |
| packages/ssh          | 1/1 ok          | 34 ok                    | 0                                                                                                                                                            |
| scripts               | 6 ok, 1 falla   | 56 ok, 2 fallan, 1 skip  | `build-desktop-artifact.test.ts`: 2 tests WSL; el fixture usa `${stem}/t3` (`:67`) y la validación exige `${stem}/r4code` (`build-desktop-artifact.ts:3548`) |
| apps/desktop          | 40 ok, 4 fallan | 255 ok, 6 fallan         | ver abajo                                                                                                                                                    |
| apps/server           | 33 ok, 1 falla  | 327 ok, 1 fallan, 1 skip | `src/cli/doctor.test.ts:161`: espera "Stop R4Code server…", recibe "Stop T3 Code server…" (`DatabaseMaintenance.ts:41`)                                      |
| apps/web              | 21 ok, 2 fallan | 147 ok, 2 fallan         | `updateEverything.logic.test.ts` y `ProjectSettingsPanel.logic.test.ts` esperan "R4Code", reciben "T3 Code" (strings de `packages/client-runtime`)           |
| .github (node --test) | 2/2 ok          | 3 + 21 ok                | 0                                                                                                                                                            |

Fallos de apps/desktop:

- `DesktopClerk.test.ts` (dev): espera `setPath:userData:/tmp/app-data/t3code-dev`, recibe `r4code-dev`.
- `DesktopLifecycle.test.ts` "relaunches without the app link…": el test pasa `T3CODE://pair?token=spent` (sin renombrar, `apps/desktop/src/app/DesktopLifecycle.test.ts:267`) y el código ya no lo descarta al relanzar.
- `DesktopLinuxUrlHandler.test.ts` (2) y `DesktopPreReadyPlatform.test.ts` (2): esperan `MimeType=x-scheme-handler/t3code;` / entrada `.desktop` vieja.

Cómo se testea hoy: vitest por paquete (`vp test run`), typecheck `effect-tsgo tsrs --noEmit` vía `vp run typecheck`; los `.cjs` de `.github/scripts` con `node --test`. Los workflows y PKGBUILD no tienen tests de ejecución más allá de `workflow-credentials.test.cjs`, `vercel-deployment-output.test.cjs` y `scripts/aur-release.test.ts`.

---
type: research
task: issue-1-instalacion-paralela
area: C (preguntas 6, 7, 8)
base: /home/agents/.t3/worktrees/r4code/issue1-base-a8860fa (commit a8860fa47)
---

# Área C · Actualizaciones, releases y dominios (estado actual)

Rutas relativas a la raíz del repo. Solo describe el estado de `a8860fa47`, sin recomendaciones.

## 6. Actualizaciones y releases

### El feed del escritorio sale de `app-update.yml`, generado en build a partir de `GITHUB_REPOSITORY`

- electron-builder recibe `publish` = `{provider:"github", owner, repo, releaseType, channel?}`. owner/repo salen de
  `T3CODE_DESKTOP_UPDATE_REPOSITORY` o, si no está, de `GITHUB_REPOSITORY`. Sin ninguno de los dos, `publish` queda en null (sin feed)
  — `scripts/build-desktop-artifact.ts:2735-2759`, `scripts/build-desktop-artifact.ts:2872-2888`.
- Los workflows no setean `T3CODE_DESKTOP_UPDATE_REPOSITORY` (git grep: solo aparece en el script y en la web), así que en CI
  el feed apunta al repo que ejecuta el workflow.
- Canal: si la versión termina en `-nightly.YYYYMMDD.N` → `nightly` (prerelease, `channel: nightly`); si no → `latest`
  — `scripts/build-desktop-artifact.ts:2761-2763`. Las versiones preview (`-pr.` / `-preview.`) salen sin feed:
  `scripts/build-desktop-artifact.ts:2765-2767`, `apps/desktop/src/updates/updateChannels.ts:1-6`.
- El AppImage publicable tiene nombre sin versión (`T3-Code-${arch}` / `T3-Code-Nightly-${arch}`) para que electron-updater
  lo reemplace en el lugar — `scripts/build-desktop-artifact.ts:2994-3000`. Linux genera AppImage + deb, no rpm
  (`scripts/build-desktop-artifact.ts:2975`).
- Con `--mock-updates` y sin repo, `publish` pasa a ser `generic` contra `http://localhost:<port>` (default 3000)
  — `scripts/build-desktop-artifact.ts:2786-2788,2880-2887`; servidor: `scripts/mock-update-server.ts`
  (`vp run start:mock-update-server`, `package.json:18`).

### En runtime el escritorio lee `app-update.yml`; una política gestionada o mock lo reemplaza por un feed `generic`

- Lectura/parseo de `app-update.yml`: `apps/desktop/src/updates/DesktopUpdates.ts:296-309`, `:1382-1383`.
- Orden de prioridad del feed: mock (`localhost:mockUpdateServerPort`) > `policy.feedUrl` (mirror del admin) > GitHub
  — `apps/desktop/src/updates/DesktopUpdates.ts:1394-1405`. Política: `apps/desktop/src/updates/DesktopUpdatePolicy.ts:20-89`.
- Canal elegido por el usuario (`settings.updateChannel`: stable|nightly) → `electronUpdater.setChannel`, `allowPrerelease`
  solo en nightly — `apps/desktop/src/updates/DesktopUpdates.ts:579-595`. Etiquetas "Stable"/"Nightly": `:379-380`.
- Se desactiva con `T3CODE_DISABLE_AUTO_UPDATE` o si falta el feed — `apps/desktop/src/updates/DesktopUpdates.ts:357-372,485-490`.
- electron-updater `6.8.9` (`apps/desktop/package.json:28`) con un parche (`pnpm-workspace.yaml:293`,
  `patches/electron-updater@6.8.9.patch:226-320`): `GitHubProvider` lee el puntero `releases/download/update-feed/<channel>.json`
  y recorre la API REST `/repos/{owner}/{repo}/releases` (hasta 5 páginas). En un fork sin puntero devuelve null y sigue con el feed atom.
- La web arma los links de "release notes" con `T3CODE_DESKTOP_UPDATE_REPOSITORY || GITHUB_REPOSITORY` en build
  — `apps/web/vite.config.ts:52-55,471`, `apps/web/src/components/desktopUpdate.logic.ts:39-51`.
- Pantalla de recuperación del arranque con URL fija `https://github.com/pingdotgg/t3code/releases`
  — `apps/desktop/src/app/DesktopStartupRecovery.ts:23`.
- Docs de la librería: https://www.electron.build/auto-update , https://www.electron.build/configuration/publish (provider github: owner/repo/channel/releaseType).

### Servidor/CLI: la versión se consulta en npm (`t3`) y se instala el archivo de un GitHub Release fijo (`pingdotgg/t3code`)

- Diseño (launcher estable, trial/commit, snapshot SQLite, ack del cliente): `docs/internals/07_server-updates.md:1-44`.
- Repo fijo: `CLI_RELEASE_REPOSITORY = "pingdotgg/t3code"`; base de descargas `https://github.com/pingdotgg/t3code/releases/download/v<ver>`,
  sobrescribible con `T3CODE_RELEASE_BASE_URL` — `packages/shared/src/cliRelease.ts:6-9,45-68`. Índice de la API: `:136`.
  Nombres de archivo `t3-<ver>-<platform-arch>.tar.gz|zip`: `:14-43`. Canales stable|nightly|preview según el sufijo de la versión: `:88-91`.
  Feed de mirror `latest|nightly-<os>.yml`: `:110-120`.
- Consulta de versión publicada: RPC `serverGetNpmRelease` → `npm view t3@<spec>` o `https://registry.npmjs.org/t3/<spec>`
  — `apps/server/src/cloud/npmRelease.ts:59-100`, `apps/server/src/ws.ts:2960`.
- `t3 update` (CLI): resuelve la versión desde la API de GitHub o un mirror, instala un runtime fijado y vuelve a apuntar el launcher
  — `apps/server/src/cli/update.ts:112-217,423-475`. Mensajes con `pingdotgg/t3code` fijos: `:167,655`. Unidad systemd `t3code.service`: `:400`.
- Self-update remoto (servicio) → `ensurePinnedRuntimeInstalled` descarga desde `cliReleaseAssetUrl`
  — `apps/server/src/cloud/selfUpdate.ts:177,217`, `apps/server/src/cloud/pinnedRuntime.ts:154,362-376`.
- Instaladores y launcher npm con repo fijo: `scripts/install.sh:13-21,202`, `scripts/install.ps1:12-20,164`,
  `scripts/npm-launcher/t3.mjs:81,182`. Paquete npm `t3`, bin `t3`: `apps/server/package.json:2,10-11`.

### Un único workflow `release.yml` publica todo; cada job de publicación está atado a `pingdotgg/t3code`

- Disparadores: tag `v*.*.*` (excepto nightly/preview), cron `8,38 * * * *` (nightly), dispatch preview|stable|nightly
  — `.github/workflows/release.yml:3-25`. `resolve_commit` exige `github.repository == 'pingdotgg/t3code'` — `:56`
  (en un fork todo el pipeline queda saltado, porque los demás jobs dependen de este).
- Matriz desktop vía `release-desktop.yml` (mac dmg arm64/x64, linux AppImage x64/arm64, win nsis x64/arm64) — `.github/workflows/release.yml:650-800`;
  build: `.github/workflows/release-desktop.yml:660-684` (`vp run dist:desktop:artifact`).
- `release`: sube `*.yml`/blockmap (feeds), AppImage y deb a un GitHub Release (`--repository ${{ github.repository }}`) — `.github/workflows/release.yml:803-1034`.
- `update_feed`: mantiene la release `update-feed` con `nightly.json` (solo pingdotgg) — `.github/workflows/release.yml:1040-1088`, `.github/scripts/check-nightly-release.cjs:124-170`.
- `publish_cli`: `npm publish ./npm-packages/t3.tgz --tag latest|nightly --provenance`, trusted publisher, environment `production`
  — `.github/workflows/release.yml:1109-1175`; dist-tag: `:165,208`. Empaquetado: `scripts/build-npm-launcher.ts` (`release.yml:628`).
- `publish_aur` → `publish-aur.yml` (requiere pingdotgg, `AUR_SSH_PRIVATE_KEY`) → `packaging/aur/scripts/release.sh` — `.github/workflows/publish-aur.yml:37-66`.
  Paquetes `t3code-bin` / `t3code-nightly-bin`, `repo='pingdotgg/t3code'`, push a `ssh://aur@aur.archlinux.org/<pkg>.git`
  — `packaging/aur/scripts/release.sh:5-13,90-111`; PKGBUILD con URLs fijas: `packaging/aur/t3code-bin/PKGBUILD:3,8,49-53,69-78`.
- deb: solo como asset del GitHub Release (no hay repo apt). rpm: no encontrado.
- Web hospedada: `build_web`/`deploy_web` en Vercel (secrets `VERCEL_*`), dominios `app/latest/nightly.app.t3.codes` — `.github/workflows/release.yml:1193-1370`.
- Otros con el repo fijo: `deploy-relay.yml:28`, `mobile-*.yml` (por ejemplo `mobile-eas-production.yml:79`). Telemetría `channel` = `dev` fuera de pingdotgg: `release.yml:601`, `release-desktop.yml:398`.

## 7. Dominios y servicios externos fijos

### Tabla de valores fijos

| Valor                                                                               | Archivo:línea                                                                                                                                                                          | Uso                                                        |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `pingdotgg/t3code`                                                                  | `packages/shared/src/cliRelease.ts:6`                                                                                                                                                  | descargas e índice del CLI                                 |
| `pingdotgg/t3code`                                                                  | `scripts/install.sh:20`, `scripts/install.ps1:19`, `scripts/npm-launcher/t3.mjs:81`                                                                                                    | instaladores / launcher npm                                |
| `pingdotgg/t3code`                                                                  | `apps/desktop/src/app/DesktopStartupRecovery.ts:23`                                                                                                                                    | link de recuperación                                       |
| `pingdotgg/t3code`                                                                  | `apps/server/src/triage/TriageService.ts:19`                                                                                                                                           | clone del repo para el triage                              |
| `pingdotgg/t3code`                                                                  | `.github/workflows/release.yml:56,1043`, `publish-aur.yml:40`, `deploy-relay.yml:28`                                                                                                   | gate de los workflows                                      |
| `GITHUB_REPOSITORY` (dinámico)                                                      | `scripts/build-desktop-artifact.ts:2741`                                                                                                                                               | owner/repo del feed del escritorio                         |
| `t3` (npm)                                                                          | `apps/server/package.json:2`, `apps/server/src/cloud/npmRelease.ts:66,90`                                                                                                              | paquete CLI / consulta de versión                          |
| `t3code-bin`, `t3code-nightly-bin`                                                  | `packaging/aur/scripts/release.sh:10-13`                                                                                                                                               | paquetes AUR                                               |
| `com.t3tools.t3code`                                                                | `scripts/build-desktop-artifact.ts:66`, `:3004` (metainfo)                                                                                                                             | appId del escritorio                                       |
| esquemas `t3code`, `t3code-dev`                                                     | `scripts/build-desktop-artifact.ts:2931,2984`                                                                                                                                          | protocolo URL del escritorio                               |
| canales `latest`/`nightly`                                                          | `scripts/build-desktop-artifact.ts:2761-2763`                                                                                                                                          | electron-builder / feeds `*.yml`                           |
| npm dist-tags `latest`/`nightly`                                                    | `.github/workflows/release.yml:165,208`                                                                                                                                                | `npm publish --tag`                                        |
| `https://app.t3.codes`                                                              | `packages/shared/src/connectAuth.ts:10`, `packages/shared/src/providerAuthReturnUrl.ts:10`                                                                                             | app hospedada, OAuth fuera de banda, return URL            |
| `latest/nightly.app.t3.codes`                                                       | `apps/web/vercel.ts:3-6`, `apps/server/src/cloud/publicConfig.ts:118`, `release.yml:1339-1341`                                                                                         | router y canales de la web                                 |
| `https://relay.t3.codes`                                                            | `.env.example:22` → build `apps/server/vite.config.ts:156`, `apps/mobile-nitro/src/cloud/config.ts:4`                                                                                  | relay de T3 Connect                                        |
| `T3CODE_RELAY_URL` (runtime)                                                        | `apps/server/src/cloud/publicConfig.ts:105-107`                                                                                                                                        | override del relay                                         |
| Clerk `pk_live_…` (clerk.t3.codes), JWT `t3-relay`, CLI OAuth client id             | `.env.example:9-11` → `release.yml:470-500` (preview) / environment `production`                                                                                                       | login de Connect y OAuth del CLI                           |
| `clerk.t3.codes` (relying party de passkeys)                                        | `apps/mobile/app.config.ts:80,88,96`                                                                                                                                                   | passkeys móviles                                           |
| `https://ingest.t3.codes` + clave `phc_…`                                           | `apps/server/src/telemetry/AnalyticsService.ts:70-76`                                                                                                                                  | telemetría (PostHog; override `T3CODE_TELEMETRY_HOST/KEY`) |
| `https://api.axiom.co/v1/traces`                                                    | `apps/mobile/app.config.ts:494`, `.env.example:29`                                                                                                                                     | trazas OTLP móviles                                        |
| OTLP del relay (build)                                                              | `apps/server/src/cloud/publicConfig.ts:19-21,94-97`                                                                                                                                    | trazas del cliente del relay                               |
| iOS/Android `com.t3tools.t3code{,.dev,.preview}`, esquemas `t3code{,-dev,-preview}` | `apps/mobile/app.config.ts:77-95`                                                                                                                                                      | IDs de la app móvil                                        |
| EAS `owner: pingdotgg`, projectId `d763fcb8-…`                                      | `apps/mobile/app.config.ts:499-503`                                                                                                                                                    | Expo/EAS                                                   |
| `com.t3tools.nitrotrial{,.dev}`                                                     | `apps/mobile-nitro/android/app/build.gradle.kts:12`, `apps/mobile-nitro/ios/ReactNitro.xcodeproj/project.pbxproj:355,391`                                                              | mobile-nitro                                               |
| applinks `app.t3.codes`                                                             | `apps/mobile/app.config.ts:115-116,262,323`, `apps/mobile-nitro/ios/ReactNitro/ReactNitro.entitlements:13`, `apps/web/public/.well-known/{apple-app-site-association,assetlinks}.json` | universal links                                            |

- El relay y Clerk se inyectan en build: `__T3CODE_BUILD_RELAY_URL__`/`CLERK_*` vienen del env del repo — `apps/server/vite.config.ts:154-156`,
  `apps/server/src/cloud/publicConfig.ts:15-82`. En CI los provee el job `relay_public_config` (`release.yml:395-516`) y se
  pasan a desktop (`release-desktop.yml:138-141`). Infra del relay: `infra/relay`, `deploy-relay.yml` (Cloudflare, `RELAY_API_ZONE_NAME`).
- MCP OAuth es local del servidor (`apps/server/src/auth/McpOAuth.ts`); el único dominio que aparece ahí es app.t3.codes en un log (`:624`).

## 8. Construir y correr localmente (Linux)

### Hay scripts para empaquetar el escritorio y el CLI, y smoke tests de arranque; no hay medición de tiempo de arranque del empaquetado

- **AppImage + deb** (sin firma, salida en `release/`): `vp run dist:desktop:linux` (= `node scripts/build-desktop-artifact.ts --platform linux --target AppImage --arch x64`,
  `package.json:57`). Flags: `--build-version`, `--skip-build`, `--keep-stage`, `--signed`, `--mock-updates`, `--mock-update-server-port`, `--output-dir`
  — `scripts/build-desktop-artifact.ts:4363-4420`. Prerrequisitos (Rust, libsecret, ImageMagick…): `docs/operations/00_development.md:68-95`.
  Sin `GITHUB_REPOSITORY`, el build local no tiene feed (`publish: null`).
- **Desktop sin empaquetar**: `vp run start:desktop` (`package.json:16`, `apps/desktop/package.json:9`).
- **Smoke del escritorio**: `node scripts/smoke-desktop-app.ts --executable <bin> [--app apps/desktop] [--artifacts-dir <dir>]`. Lanza la app con
  `T3CODE_HOME` temporal sembrado con `scripts/fixtures/desktop-launch/statev2.sqlite`, telemetría y auto-update apagados, se conecta por CDP
  (Playwright) y espera que se vea el thread sembrado — `scripts/smoke-desktop-app.ts:1-31,71-116`. CI sin empaquetar:
  `xvfb-run -a node scripts/smoke-desktop-app.ts --executable "$(node -p "require('./apps/desktop/node_modules/electron')")" --app apps/desktop`
  (`.github/workflows/ci.yml:221-228`). Release sobre el AppImage extraído: `"$appimage" --appimage-extract` y luego
  `xvfb-run -a … --executable squashfs-root/t3code` (`.github/workflows/release-desktop.yml:740-758`).
- **CLI**: `node apps/server/scripts/cli.ts build-exe && apps/server/dist-exe/t3 --version` (`.github/workflows/ci.yml:215-217`).
  Archivo: `node scripts/build-cli-archive.ts --platform linux --arch x64 --version <v> [--resource-monitor-dir <dir>] --output-dir release-cli`;
  requiere `dist-exe/t3`, `apps/server/dist/client/index.html` (`vp run --filter t3 build`) y `dist/resource-monitor`
  — `scripts/build-cli-archive.ts:595-628,716-728`, `.github/workflows/release-desktop.yml:489-495`.
- **Smoke del CLI**: `node scripts/smoke-cli-archive.ts --archive release-cli/<file> --expect-version <v>`. Extrae, verifica que el launcher
  falle sin `T3CODE_HOME` y levanta el servidor con un home temporal (timeouts de 2/30/10/5 s) — `scripts/smoke-cli-archive.ts:46-213`, `release-desktop.yml:500`.
- **Launcher npm**: `node scripts/build-npm-launcher.ts --version <v> --output-dir npm-packages` (`release.yml:628`).
- **release-smoke**: `node scripts/release-smoke.ts` (`package.json:62`) ejercita en un tmp los pasos de release (bump de versiones,
  `resolve-nightly-release`, merge de manifiestos de update mac/win) sin publicar; corre en CI (`.github/workflows/ci.yml:663`) — `scripts/release-smoke.ts:230-419`.
- **Medición de arranque**: `vp run profile:startup` → `scripts/profile-startup.mjs` envuelve `scripts/dev-runner.ts dev` con `--import` y
  captura 20 s de perfiles en `.t3/startup-profiles/<ts>` (`scripts/profile-startup.mjs:1,132,142-152`, `docs/operations/00_development.md:46`,
  `docs/internals/16_performance-regressions.md:11`). Mide el modo dev, no el AppImage ni el archivo del CLI. Benchmarks `ab`: `scripts/metrics/*`.
  Medición de tiempo de arranque de los artefactos empaquetados: no encontrado (los smoke solo validan con timeouts).
- **Probado acá**: `node scripts/build-desktop-artifact.ts --help` en el worktree base falla en 0,17 s con `ERR_MODULE_NOT_FOUND: plist`,
  porque el worktree base no tiene `node_modules`. No se corrió ningún build (escribirían `release/` y `dist*`).

## Testing patterns

- Updater del escritorio: `apps/desktop/src/updates/DesktopUpdates.test.ts` con un `ElectronUpdater` falso de
  `apps/desktop/src/updates/updatesTestHarness.ts`; `updateMachine.test.ts`, `remoteUpdateFlow.test.ts`, `DesktopRemoteUpdates.test.ts`.
- Parche de electron-updater: `apps/desktop/src/updates/githubUpdateFeed.test.ts` instancia el `GitHubProvider` real parcheado con un
  feed atom, un puntero `update-feed` y la API simulados (`REPO = "/pingdotgg/t3code"`, `:18`).
- Publish config: `scripts/build-desktop-artifact.test.ts:340-410` usa `ConfigProvider.fromEnv({ GITHUB_REPOSITORY: "pingdotgg/t3code" })`
  y espera `{provider:"github", owner:"pingdotgg", repo:"t3code"}`; las versiones preview dan `publish: null`.
- CLI/servidor: `packages/shared/src/cliRelease.test.ts`, `apps/server/src/cli/update.test.ts`, `apps/server/src/cloud/{npmRelease,pinnedRuntime,selfUpdate,publicConfig}.test.ts`.
- Packaging: `scripts/aur-release.test.ts` (solo Linux, URLs pingdotgg en `:118`), `scripts/install.test.ts` (Linux/Windows),
  `scripts/build-npm-launcher.test.ts`, `scripts/build-cli-archive.test.ts`, `scripts/merge-*-update-manifests.test.ts`, `scripts/linux-after-pack.test.ts`.
- Workflows: `.github/scripts/check-nightly-release.test.cjs`, `workflow-credentials.test.cjs`, `relay-state-output.test.cjs` (este último lo invoca `release-smoke.ts`).
- Integración de arranque: `smoke-desktop-app.ts` (CI, en PRs que tocan el arranque: `ci.yml:221-228`) y `smoke-cli-archive.ts` (solo en release).
- Comando: `pnpm exec vp test run <files>` dentro del paquete (por ejemplo `apps/desktop`), con el PATH del toolchain primero.

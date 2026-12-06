---
type: research
task: issue-1-instalacion-paralela
area: A
base: a8860fa47 (worktree issue1-base-a8860fa, solo lectura)
---

# Área A · Identidad del escritorio y licencias/marca (estado actual)

Rutas relativas a la raíz del repo. Solo describe el estado de `a8860fa47`.

## 1. La identidad se reparte entre runtime (`apps/desktop/src`) y build (`scripts/build-desktop-artifact.ts`), sin una fuente única

- Runtime: `DesktopEnvironment` deriva branding, appUserModelId, entrada .desktop de Linux, `baseDir`/`stateDir` (`apps/desktop/src/app/DesktopEnvironment.ts:89-112`, `:144-235`).
- userData de Electron: `apps/desktop/src/app/DesktopUserData.ts:34-97`, aplicado en `apps/desktop/src/app/DesktopClerk.ts:105-107` (antes de ready) y `apps/desktop/src/app/DesktopApp.ts:398-399`.
- Nombre de app / About / AUMID: `apps/desktop/src/app/DesktopAppIdentity.ts:92-116`.
- Build: `appId`, `productName`, `artifactName`, mac/linux/win/nsis/dmg/deb se arman en `createBuildConfig` (`scripts/build-desktop-artifact.ts:2811-3051`). `DESKTOP_APP_ID` se fija en `scripts/build-desktop-artifact.ts:66`.
- Dev en macOS: el launcher reescribe Info.plist de Electron (`apps/desktop/scripts/electron-launcher.mjs:8-20`, `:261-289`).

## 2. Las variantes solo se separan en dev vs no-dev; nightly y preview comparten perfil, estado, lock y protocolo con stable

- "Dev" = existe `VITE_DEV_SERVER_URL` (`apps/desktop/src/app/DesktopConfig.ts:41`, `apps/desktop/src/app/DesktopEnvironment.ts:150-151`; en el launcher `apps/desktop/scripts/electron-launcher.mjs:8`).
- Etiqueta de etapa: Dev si es desarrollo, Nightly si la versión matchea `-(nightly|preview).YYYYMMDD.N`, si no Beta (`apps/desktop/src/app/DesktopEnvironment.ts:91-100`, `apps/desktop/src/updates/updateChannels.ts:1-6`).
- En build, el canal sale de la versión: `nightly` solo con `-nightly.YYYYMMDD.N`, el resto es `latest` (`scripts/build-desktop-artifact.ts:2758-2760`). Preview = `-pr.` o `-preview.YYYYMMDD.N`, y ese caso no tiene feed de updates (`scripts/build-desktop-artifact.ts:2761-2763`, `:2872-2887`). Los workflows de preview de macOS versionan con `-pr.<PR>.<run>` (`.github/workflows/desktop-macos-preview.yml:72`).
- Consecuencia hoy: un preview `-pr.` se empaqueta como "T3 Code (Beta)" con íconos de producción. En runtime su etiqueta es Beta porque el patrón de runtime no reconoce `-pr.`. `-preview.YYYYMMDD.N` se rotula Nightly en runtime, pero el build lo nombra Beta (`scripts/build-desktop-artifact.ts:2793-2797`).
- userData, `stateDir`, lock, protocolo, AUMID y appId **no dependen** del canal: solo de dev/no-dev. Stable, nightly y preview usan el mismo `t3code-v2`, `~/.t3/userdata`, socket y `com.t3tools.t3code`.

## 3. userData de Electron: `<appData>/t3code-v2` (prod) o `<appData>/t3code-dev` (dev)

- appData: Windows `APPDATA` o `~/AppData/Roaming`; macOS `~/Library/Application Support`; Linux `XDG_CONFIG_HOME` o `~/.config` (`apps/desktop/src/app/DesktopEnvironment.ts:152-159`).
- Prod usa `t3code-v2`. El legado es `T3 Code (Alpha)` / `t3code`, del que en Windows solo se copia `Local State` (claves safeStorage) (`apps/desktop/src/app/DesktopUserData.ts:42-96`).
- Dev usa `t3code-dev`, salvo que exista el legado `T3 Code (Dev)` (`apps/desktop/src/app/DesktopUserData.ts:42-56`).
- Migración de localStorage V1 desde los perfiles `T3 Code (Alpha)` y `t3code` (`apps/desktop/src/app/DesktopLegacyLocalStorage.ts:24`).

## 4. Directorio de estado: `T3CODE_HOME` o `~/.t3`; subdirectorio `userdata` (prod) o `dev` (dev sin T3CODE_HOME)

- `apps/desktop/src/app/DesktopStatePaths.ts:13-32`; env `T3CODE_HOME` en `apps/desktop/src/app/DesktopConfig.ts:40`.
- Dentro de `stateDir` viven `desktop-settings.json`, `client-settings.json`, `saved-environments.json`, `settings.json`, `logs/`, `browser-artifacts/` (`apps/desktop/src/app/DesktopEnvironment.ts:202-207`) y `clerk/` (`apps/desktop/src/app/DesktopClerk.ts:138`).
- Otros datos fuera de `~/.t3` usan el literal `t3code`: caché de compilación `<cache>/t3code/compile-cache` (`apps/desktop/src/compileCache.ts:16`), helpers de captura en `$XDG_DATA_HOME/t3code/...` (`apps/desktop/src/snapShot/HyprlandSnapShot.ts:18`, `apps/desktop/src/snapShot/KdeSnapShot.ts:27`, `apps/desktop/src/snapShot/GnomeCaptureSetup.ts:68`).

## 5. Instancia única: lock de Electron sobre el userData resuelto; activación por socket con hash del stateDir

- `requestSingleInstanceLock` se llama justo después de `setPath("userData")` en `apps/desktop/src/app/DesktopClerk.ts:105-112`. Clerk usa `manageSingleInstanceLock: false` (`:91`). Los eventos `second-instance` y `open-url` se encolan en `:118-133`.
- Que el lock depende del directorio userData es comportamiento de Electron (ProcessSingleton), no del código del repo. El comentario `:108` nota que Clerk omite el lock de perfil en macOS. Esto no está verificado en la documentación oficial.
- Broker / control de app: dirección derivada de `sha256(stateDir)` truncado. En Windows es `\\.\pipe\t3code-app-<hash>`; en Unix `<tmp>/t3code-<uid>/<hash>.sock`, con fallback a `/tmp` si la ruta es larga (`packages/shared/src/desktopAppControl.ts:15-42`). La usan el escritorio (`apps/desktop/src/app/DesktopAppActivation.ts:305`) y la CLI (`apps/server/src/cli/app.ts:222`). La cola de solicitudes al renderer está en `apps/desktop/src/app/DesktopAppActivationBroker.ts:28-145`.

## 6. Protocolo URL: `t3code` (prod) / `t3code-dev` (dev); los builds registran ambos en macOS y Linux

- Runtime: `apps/desktop/src/electron/ElectronProtocol.ts:15-29`. El origen del renderer es `t3code://app`.
- Build: mac `protocols.schemes ["t3code","t3code-dev"]` (`scripts/build-desktop-artifact.ts:2927-2931`); linux igual (`:2978-2983`). Windows no declara protocolos en la config.
- Linux: el escritorio escribe una entrada oculta con `MimeType=x-scheme-handler/<scheme>` (`apps/desktop/src/app/DesktopLinuxUrlHandler.ts:78-96`) y ejecuta `xdg-mime default <linuxDesktopEntryName>` (`:352-357`). Para AppImage también escribe el helper `<XDG_DATA_HOME>/<entry>/open-url` (`:110-114`).
- Dev macOS: `CFBundleURLTypes` con `t3code-dev` (`apps/desktop/scripts/electron-launcher.mjs:280-285`).

## 7. CLI shim: `<baseDir>/bin/t3` (`t3.cmd` en Windows), con enlace opcional en PATH

- Ruta: `apps/desktop/src/app/DesktopCliShim.ts:142-147`. Se escribe solo si está empaquetado, con el marcador `Written by T3 Code...` (`:13`, `:148-190`). Incrusta `T3CODE_HOME=<baseDir>` y `ELECTRON_RUN_AS_NODE=1` (`:29-68`). Se invoca en `apps/desktop/src/app/DesktopApp.ts:340` y `apps/desktop/src/backend/DesktopBackendConfiguration.ts:872`.
- "Agregar a PATH": en Unix crea un symlink `t3` en `~/.local/bin` o `~/bin`. En macOS además reconoce enlaces viejos en `/opt/homebrew/bin` y `/usr/local/bin` (`apps/desktop/src/app/DesktopCliCommand.ts:30-36`, `:342-372`). En Windows edita `HKCU\Environment\Path` vía PowerShell (`:48-61`).

## 8. Linux: entrada .desktop de runtime `com.t3tools.T3Code.desktop`; la del paquete y la metainfo dicen `t3code`

- Runtime: `com.t3tools.T3Code.desktop`, en dev `com.t3tools.T3Code.Development.desktop` (`apps/desktop/src/app/DesktopEarlyElectronStartup.ts:33-34`). Se aplica con `setDesktopName` antes de ready (`apps/desktop/src/app/DesktopPreReadyPlatform.ts:182`).
- Build: `executableName: "t3code"`, `StartupWMClass: "com.t3tools.T3Code"`, categoría Development (`scripts/build-desktop-artifact.ts:2971-2990`). Targets AppImage+deb; AppImage con feed `T3-Code-${arch}` / `T3-Code-Nightly-${arch}` (`:2991-2997`).
- deb: el paquete se llama `t3code` (deriva del `name` del package.json staged, `scripts/build-desktop-artifact.ts:4091`). Instala la metainfo en `/usr/share/metainfo/com.t3tools.t3code.metainfo.xml` y `LICENSE` en `/usr/share/doc/t3code/copyright` (`:2998-3003`).
- Metainfo: `<id>com.t3tools.t3code</id>`, `launchable t3code.desktop`, URLs a `pingdotgg/t3code` (`apps/desktop/resources/linux/com.t3tools.t3code.metainfo.xml:3-31`).
- AUR `t3code-bin`: `/opt/t3code-bin`, `/usr/bin/t3code`, `t3code.desktop`, ícono `t3code.png`, `conflicts=('t3code')` (`packaging/aur/t3code-bin/PKGBUILD:3-105`). También existe `packaging/aur/t3code-nightly-bin/`.

## 9. Windows NSIS: one-click per-user, GUID derivado del appId, nombres de proceso fijos en `installer.nsh`

- Config: `nsis { differentialPackage, include installer.nsh }`, ícono `icon.ico`. No define `guid`, `oneClick` ni `perMachine` (`scripts/build-desktop-artifact.ts:3023-3049`).
- Con electron-builder 26.16.1, el GUID es `UUIDv5(appId)` y el directorio de instalación es `$LocalAppData\Programs\<APP_FILENAME>`. En one-click per-user, `APP_FILENAME` es `sanitizedName` = `t3code` (`node_modules/.../app-builder-lib/out/targets/nsis/NsisTarget.js:170-179`, `targets/targetUtil.js:40-42`, `templates/nsis/multiUser.nsh:30`; leído del node_modules del worktree de trabajo, misma versión fijada en `apps/desktop/package.json`).
- `installer.nsh` busca procesos por nombre fijo `'T3 Code (Alpha)'`, `'T3 Code (Beta)'` y `'T3 Code (Nightly)'` (`apps/desktop/resources/installer.nsh:11-35`).
- AUMID: `com.t3tools.t3code` (dev: `.dev`), con override `T3CODE_DESKTOP_APP_USER_MODEL_ID` (`apps/desktop/src/app/DesktopEnvironment.ts:232-234`, `apps/desktop/src/app/DesktopConfig.ts:42`).

## 10. macOS: bundle `<productName>.app` con `CFBundleIdentifier` = appId para todos los canales

- `appId com.t3tools.t3code`; productName `T3 Code (Beta)` (de `apps/desktop/package.json:47`) o `T3 Code (Nightly)` (`scripts/build-desktop-artifact.ts:2793-2797`, `:2829-2831`). Categoría developer-tools, `extendInfo` y protocolos en `:2888-2946`. DMG con título `<productName> <version> Installer` y fondo por canal (`:2947-2964`, `apps/desktop/resources/dmg/`).
- La firma con passkeys usa `<teamId>.<appId>` (`scripts/build-desktop-artifact.ts:1351-1391`).
- Dev: `com.t3tools.t3code.dev.<basename-del-repo>` y nombre "T3 Code (Dev)" (`apps/desktop/scripts/electron-launcher.mjs:12-19`).

## Tabla de identificadores

| Identificador                | Valor                                                                            | Archivo                                                                                           | Para qué                                          |
| ---------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| appId (build)                | `com.t3tools.t3code`                                                             | scripts/build-desktop-artifact.ts:66,2829                                                         | CFBundleIdentifier, GUID NSIS, base de firma mac  |
| productName                  | `T3 Code (Beta)` / `T3 Code (Nightly)`                                           | apps/desktop/package.json:47; scripts/build-desktop-artifact.ts:2793-2797                         | Nombre de .app, .exe y DMG                        |
| Nombre de app en runtime     | `T3 Code <Dev\|Beta\|Nightly>`                                                   | apps/desktop/src/app/DesktopAppIdentity.ts:95-97                                                  | `app.setName` / User-Agent                        |
| displayName                  | `T3 Code (<etapa>)`                                                              | apps/desktop/src/app/DesktopEnvironment.ts:89-112                                                 | About, entradas .desktop                          |
| artifactName                 | `T3-Code-${version}-${arch}.${ext}`; AppImage `T3-Code[-Nightly]-${arch}`        | scripts/build-desktop-artifact.ts:2831,2993-2996                                                  | Nombres de artefactos y feed                      |
| package name staged          | `t3code`; sidecar `t3code-server`                                                | scripts/build-desktop-artifact.ts:4091,3190                                                       | deb, dir NSIS, sidecar del server                 |
| Ejecutable Linux             | `t3code`                                                                         | scripts/build-desktop-artifact.ts:2973                                                            | Binario AppImage/deb                              |
| StartupWMClass / desktopName | `com.t3tools.T3Code` / `com.t3tools.T3Code[.Development].desktop`                | scripts/build-desktop-artifact.ts:2987; apps/desktop/src/app/DesktopEarlyElectronStartup.ts:33-34 | Asociación ventana-launcher, xdg-mime             |
| Metainfo id / launchable     | `com.t3tools.t3code` / `t3code.desktop`                                          | apps/desktop/resources/linux/com.t3tools.t3code.metainfo.xml:3,21                                 | AppStream (deb)                                   |
| AUMID                        | `com.t3tools.t3code[.dev]`                                                       | apps/desktop/src/app/DesktopEnvironment.ts:232-234                                                | Taskbar / notificaciones Windows                  |
| userData                     | `t3code-v2` / `t3code-dev` (legado `T3 Code (Alpha)`, `t3code`, `T3 Code (Dev)`) | apps/desktop/src/app/DesktopUserData.ts:42-65                                                     | Perfil Chromium; base del lock de instancia única |
| baseDir                      | `T3CODE_HOME` o `~/.t3`                                                          | apps/desktop/src/app/DesktopStatePaths.ts:13-21                                                   | Raíz de estado y de `bin/`                        |
| stateDir                     | `<baseDir>/userdata` o `<baseDir>/dev`                                           | apps/desktop/src/app/DesktopStatePaths.ts:23-32                                                   | Settings, logs, clerk, hash del socket            |
| Socket / pipe de control     | `<tmp>/t3code-<uid>/<sha>.sock`, `\\.\pipe\t3code-app-<sha>`                     | packages/shared/src/desktopAppControl.ts:15-42                                                    | Activación CLI→app                                |
| Protocolo                    | `t3code` / `t3code-dev`                                                          | apps/desktop/src/electron/ElectronProtocol.ts:16-17; scripts/build-desktop-artifact.ts:2930,2981  | Origen del renderer, deep links                   |
| CLI shim                     | `<baseDir>/bin/t3[.cmd]`; symlink `~/.local/bin/t3`                              | apps/desktop/src/app/DesktopCliShim.ts:142-147; apps/desktop/src/app/DesktopCliCommand.ts:30-36   | Comando `t3`                                      |
| Marcador del shim            | `Written by T3 Code: runs the desktop app's bundled t3 CLI.`                     | apps/desktop/src/app/DesktopCliShim.ts:13                                                         | No pisar shims ajenos                             |
| Bundle ID dev macOS          | `com.t3tools.t3code.dev.<repo>`                                                  | apps/desktop/scripts/electron-launcher.mjs:16-18                                                  | Aislar instancias dev                             |
| Nombres de proceso NSIS      | `T3 Code (Alpha\|Beta\|Nightly)`                                                 | apps/desktop/resources/installer.nsh:19-27                                                        | Detectar app abierta al instalar                  |
| deb maintainer               | `T3 Tools <hello@t3.codes>`                                                      | scripts/build-desktop-artifact.ts:2977                                                            | Metadatos deb                                     |
| Metadatos staged             | homepage `https://t3.codes`, author `T3 Tools`, license MIT                      | scripts/build-desktop-artifact.ts:4099-4103                                                       | package.json del bundle                           |
| DBus / captura               | `com.t3tools.SnapShot`, `com.t3tools.T3Code.KdeCapture.desktop`                  | apps/desktop/src/snapShot/linuxCaptureSession.ts:21; apps/desktop/src/snapShot/KdeSnapShot.ts:18  | Atajo de captura Linux                            |
| service.namespace OTel       | `t3code`                                                                         | apps/desktop/src/app/DesktopObservability.ts:659                                                  | Telemetría                                        |

## Pregunta 2 · LICENSE, avisos de terceros, TRADEMARK y assets

### LICENSE (MIT, "T3 Tools Inc.") solo se empaqueta explícitamente en deb y AUR

- `LICENSE:1-3`. En deb va a `/usr/share/doc/t3code/copyright` (`scripts/build-desktop-artifact.ts:3002`). AUR lo descarga de `pingdotgg/t3code` (`packaging/aur/t3code-bin/PKGBUILD:49-50,104-105`). No se encontraron otras copias explícitas en la config de mac/win.

### Los avisos de terceros se generan en el build de web como `third-party-licenses.json` y se muestran en Settings

- Plugin Vite `thirdPartyLicensesPlugin`, que cubre los bundles web, server y desktop (`apps/web/vite.config.ts:423-431`). Emite `third-party-licenses.json` (`scripts/lib/third-party-licenses.ts:10,1033-1073`).
- Avisos manuales en `third-party-licenses.config.json`; plantillas SPDX en `third-party-licenses/spdx/v3.28.0/`. `vp run licenses:sync` (`package.json:23`, `scripts/sync-third-party-license-notices.ts`).
- La UI lo lee en `apps/web/src/components/settings/OpenSourceLicenses.tsx:38`. El escritorio lo recibe dentro de `apps/server/dist/client`.
- CLI: `scripts/licenses/libatomic.LICENSE` se copia al archivo de la CLI (`scripts/build-cli-archive.ts:306-317`).

### TRADEMARK.md excluye la marca del MIT y lista nombres, íconos y dominios protegidos

- `TRADEMARK.md:1-12`; se referencia desde `AGENTS.md`, `CONTRIBUTING.md`, `docs/README.md` y `docs/user/faq.md`. No se empaqueta en artefactos (no encontrado).

### Íconos: tres proyectos Icon Composer (dev/nightly/prod) en `assets/`; el build elige por canal

- Fuente y flujo: `assets/README.md`. `vp run icons:export` / `icons:check` (`package.json:20-21`, `scripts/export-brand-icons.ts`; requiere macOS + Icon Composer). Los PNG de macOS se exportan a mano. Android: `icons:export:android`.
- Mapa de rutas: `scripts/lib/brand-assets.ts:1-48`. Prod = `assets/prod/black-*` / `t3-black-*`; nightly = `assets/nightly/nightly-*`; dev = `assets/dev/blueprint-*`.
- Build: `resolveDesktopBuildIconAssets` (nightly o prod; preview usa prod) (`scripts/build-desktop-artifact.ts:2767-2780`). Se convierten a icns/png/ico en `assertPlatformBuildResources` (`:3052-3069`, `:2516-2682`). Iconos Linux en 9 tamaños (`:65`). Los assets web se aplican a `apps/server/dist/client` con `applyWebBrandAssets` (`:3954`, `scripts/apply-web-brand-assets.ts`).
- Runtime sin empaquetar: `apps/desktop/src/app/DesktopAssets.ts:63-74` (dev/prod desde `assets/`). Dev macOS: `apps/desktop/scripts/electron-launcher.mjs:21-27`.

## Testing patterns

Tests que cubren identidad, userData y estado hoy (vitest vía `vp test`, `@effect/vitest` `it.effect` con FileSystem en memoria o temporal):

- `apps/desktop/src/app/DesktopUserData.test.ts:9,53`: copia de `Local State` en Windows desde `t3code` / `T3 Code (Alpha)` y limpieza de cachés GPU.
- `apps/desktop/src/app/DesktopAppIdentity.test.ts:151,163`: perfil V2 aislado aunque exista V1; nombre de producto válido para el User-Agent (Beta). Usa un `ElectronApp` falso que registra llamadas.
- `apps/desktop/src/app/DesktopEnvironment.test.ts:41,63`: sidecar del server en Windows; estado de dev separado del de prod.
- `packages/shared/src/desktopAppControl.test.ts:6,31`: rutas del socket y pipe de Windows.
- `apps/desktop/src/app/DesktopCliShim.test.ts:72-112`: contenido del shim (AppImage, `T3CODE_HOME` bajo sudo, Windows). `apps/desktop/src/app/DesktopCliCommand.test.ts`: enlace en PATH.
- `apps/desktop/src/app/DesktopLinuxUrlHandler.test.ts` y `DesktopEarlyElectronStartup.test.ts`: entrada oculta / xdg-mime y opciones previas a ready.
- `apps/desktop/scripts/electron-launcher.test.mjs`: ejecuta el launcher real con imports inertes (vm), sin lanzar Electron.
- `scripts/build-desktop-artifact.test.ts`: 24 casos, incluidos preview sin feed (`:316`), nombres de AppImage por canal (`:394`) y bundle de preview no confiable (`:860`).
- Ninguno afirma explícitamente los valores `com.t3tools.t3code`, `t3code-v2` o `t3code`/`t3code-dev` como contrato de paralelismo entre canales (no encontrado).

Cómo correrlos (desde el paquete dueño, con PATH del toolchain primero; no ejecutados en esta investigación porque la base es de solo lectura):

```
cd apps/desktop && pnpm exec vp test run src/app/DesktopUserData.test.ts src/app/DesktopAppIdentity.test.ts src/app/DesktopEnvironment.test.ts src/app/DesktopCliShim.test.ts scripts/electron-launcher.test.mjs
cd packages/shared && pnpm exec vp test run src/desktopAppControl.test.ts
cd scripts && pnpm exec vp test run --config ../vite.config.ts build-desktop-artifact.test.ts
```

(scripts de test: `apps/desktop/package.json:10`, `scripts/package.json:8`, `packages/shared/package.json:737`.)

---
task: issue-1-instalacion-paralela
type: design-discussion
repo: ram4-dev/r4code
branch: agent/issue-1-f1-instalar-r4code-junto-a-t3-claude
sha: 5dcde1bbf (diseño actualizado tras Resolved Design Questions)
---

# Design discussion · F1 instalación paralela de R4Code junto a T3

## Summary of change request

R4Code tiene que poder instalarse en la misma máquina y el mismo usuario que T3 Code sin pisarse. El escritorio y la CLI usan un directorio de usuario y un canal de updates propios. Instalar, actualizar o desinstalar una variante no toca los datos, el actualizador ni el servicio de la otra. Hay que revisar branding, identificadores, canal, rutas y migraciones conservando MIT y los avisos de terceros, y dejar decididos (documentados, no implementados) dominio, relay, firma y distribución móvil. "Sólo el dueño del entorno puede administrar su instalación". La evidencia es un recorrido real en un usuario de prueba (instalar, crear proyecto, actualizar, desinstalar) y la medición de arranque en frío de ambas variantes.

## Current State

- En el `main` del fork (`a8860fa47`) el producto se identifica en todos lados como T3 Code. Un build del fork se instala como "T3 Code (Beta)", con los íconos de T3, en la misma carpeta de aplicación, con el mismo perfil de Chromium, el mismo lock de instancia única, el mismo protocolo `t3code://`, la misma entrada `.desktop` y el mismo directorio `~/.t3`. Abrir uno con el otro abierto enfoca la instancia existente. Instalar el `.deb` o el instalador de Windows reemplaza al de T3.
- La CLI se llama `t3`, se instala en `~/.local/bin/t3` y registra el servicio `t3code.service`. Si ya hay uno, se niega a crear otro para otro home.
- El escritorio busca updates en el repo que corrió el build (en un build local, en ninguno). La CLI consulta versiones del paquete npm `t3` de T3 y baja binarios de `pingdotgg/t3code`.
- Por defecto se envía analítica a `ingest.t3.codes` con la clave de T3.
- Un proceso lanzado por T3 hereda `T3CODE_HOME=/home/agents/.t3` y `T3_BOOT_SERVICE_UNIT` (comprobado en este shell de agente). Un R4Code arrancado desde ahí usaría los datos vivos de T3.
- La rama tiene encima el commit WIP `b0b4bb2ea` (rebrand de 418 archivos). Rompe typecheck y 11 tests, borra migraciones, recorta `release.yml` y cambia scopes de sesiones existentes.

## Desired End State

- **Escritorio R4Code**: se instala como "R4Code (Beta)" con ícono propio. Tiene appId `io.github.ram4dev.r4code`, ejecutable y paquete `r4code`, perfil `~/.config/r4code`, estado en `~/.r4code/userdata` y protocolo `r4code://`. Usa entrada `.desktop` y AUMID propios, y su caché de updater es `r4code-updater`. Busca updates en `ram4-dev/r4code`. Puede correr al mismo tiempo que T3, con ventanas, puertos e instancias separados.
- **CLI R4Code**: comando `r4code` (shim del escritorio en `~/.r4code/bin/r4code` y launcher en `~/.local/bin/r4code`). Home por defecto `~/.r4code`, que se cambia con `R4CODE_HOME` o `--base-dir`. Servicio `r4code.service` (launchd `io.github.ram4dev.r4code.service`, tarea Windows `r4code-<DOMAIN>-<USER>`). `r4code update` baja de `ram4-dev/r4code`. `r4code uninstall` sólo quita lo de R4Code.
- T3 y R4Code no leen las variables de identidad del otro, en ninguno de los dos sentidos.
- R4Code no envía datos a servicios de T3 Tools (analítica, relay, Clerk). Ver Q3 A y Q4 A (D23, D29).
- LICENSE (MIT, T3 Tools Inc.) intacta y empaquetada en todos los artefactos. Avisos de terceros sin cambios.
- `docs/r4code/distribucion.md` registra la identidad, dónde viven los datos, cómo instalar y desinstalar R4Code, y las decisiones de dominio, relay, firma y móvil.
- La administración de la instalación la hace el usuario del SO del host y las sesiones a las que él delega `environment:maintain`/`access:write` (Q2 A, D28).
- En macOS el escritorio consulta su feed y avisa de las versiones nuevas, pero no se instala solo: ofrece la descarga (Q5 C, D21).

## What we're not doing

- No renombramos el prefijo `T3CODE_*` en general, ni los paquetes `@t3tools/*`, ni el nombre `t3` del paquete server (las claves deterministas de Effect `t3/...` dependen de él: el WIP rompió typecheck por eso).
- No regeneramos catálogos i18n ni cambiamos la prosa "T3 Code" dentro de la app en F1. Eso depende de Q1.
- No tocamos `release.yml`, `release-desktop.yml`, `publish-aur.yml` ni `packaging/aur/`. Están condicionados a `github.repository == 'pingdotgg/t3code'` y en el fork no corren. No publicamos releases, npm, AUR ni stores. No desplegamos.
- No implementamos dominio, relay, firma ni móvil (sólo se deciden: Q4–Q6).
- No importamos datos de una instalación de T3 a R4Code. La instalación paralela arranca vacía.
- No cambiamos móvil (`apps/mobile`, `apps/mobile-nitro`), marketing ni `docs/user` de upstream.
- No resolvemos las colisiones residuales listadas en D16.
- No agregamos roles nuevos de usuario: eso es A1.

## Proposed End State Architecture

### Forma de los datos: quién es dueño de la identidad

El cambio cruza escritorio (runtime y build), servidor/CLI, scripts y web. Hay dos formas posibles:

**Forma A · módulo de identidad estático, un solo dueño** (elegida; forma final tras resolver Q1–Q7)

```ts
// packages/shared/src/distribution.ts  (subpath @t3tools/shared/distribution; archivo nuevo, sin contraparte upstream)
export interface DistributionIdentity {
  readonly name: string;
  readonly slug: string;
  readonly cliCommand: string;
  readonly homeDirName: string;
  readonly env: {
    readonly home: string;
    readonly serviceUnit: string;
    readonly serviceLauncherContext: string;
  };
  readonly envStripPrefix: string;
  readonly reverseDns: string;
  readonly desktopEntryId: string;
  readonly userDataDir: { readonly production: string; readonly development: string };
  readonly scheme: { readonly production: string; readonly development: string };
  readonly legacyDesktopProfiles: ReadonlyArray<string>;
  readonly releaseRepository: string;
  readonly publisher: string;
  readonly npmPackage: string | null;
  readonly telemetry: { readonly host: string; readonly key: string } | null;
  readonly macInstallsUpdates: boolean;
  readonly attribution: string;
}

export const Distribution: DistributionIdentity = {
  name: "R4Code", // upstream: "T3 Code"
  slug: "r4code", // ejecutable, paquete staged/deb, unidad systemd, carpeta Windows
  cliCommand: "r4code", // launcher en PATH, shim y nombre del comando raíz (upstream: "t3")
  homeDirName: ".r4code", // upstream: ".t3"
  env: {
    home: "R4CODE_HOME", // upstream: T3CODE_HOME
    serviceUnit: "R4CODE_BOOT_SERVICE_UNIT", // upstream: T3_BOOT_SERVICE_UNIT
    serviceLauncherContext: "R4CODE_SERVICE_LAUNCHER_CONTEXT", // upstream: T3_SERVICE_LAUNCHER_CONTEXT
  },
  envStripPrefix: "R4CODE_", // las terminales lo filtran además de T3CODE_
  reverseDns: "io.github.ram4dev.r4code", // appId, AUMID, label launchd (+".service"), metainfo (Q4 A)
  desktopEntryId: "io.github.ram4dev.R4Code", // .desktop runtime y StartupWMClass
  userDataDir: { production: "r4code", development: "r4code-dev" },
  scheme: { production: "r4code", development: "r4code-dev" },
  legacyDesktopProfiles: [], // no importar perfiles V1 de T3 (D7)
  releaseRepository: "ram4-dev/r4code",
  publisher: "ram4-dev", // author/maintainer del paquete staged y del deb
  npmPackage: null, // sin publicación npm: no se consulta el registro (D12)
  telemetry: null, // Q3 A: sin destino por defecto
  macInstallsUpdates: false, // Q5 C: builds ad hoc; Squirrel.Mac rechaza instalarlos (D21)
  attribution:
    "Unofficial fork of T3 Code by T3 Tools Inc. Not affiliated with or endorsed by T3 Tools. MIT License.",
};

export const distributionReleasesUrl = `https://github.com/${Distribution.releaseRepository}/releases`;
export const distributionReleasePageUrl = (version: string) =>
  `${distributionReleasesUrl}/tag/v${encodeURIComponent(version)}`;
```

La interfaz existe para que los campos anulables (`npmPackage`, `telemetry`) y el booleano de macOS tengan su tipo real: con `as const` TypeScript los fijaría a `null`/`false` y las ramas de quien llama quedarían como código muerto para el compilador.

Cada sitio que hoy tiene un literal de identidad importa el campo. Las rutas siguen saliendo de sus resolvers actuales (`resolveBaseDir`, `resolveDesktopBaseDir/StateDir`, `resolveUserDataPath`), que son los dueños de las rutas. Sólo cambia de dónde toman el nombre. Los archivos que no son TS (`install.sh`, `install.ps1`, `installer.nsh`, metainfo XML) llevan literales y los cubren sus tests (`scripts/install.test.ts`, `build-desktop-artifact.test.ts`).

**Forma B · identidad inyectada en build y en entorno** (descartada)

Los literales upstream quedan como defaults y se cambian con `DISTRIBUTION_JSON` en CI, con `define` de Vite en los bundles y con overrides de entorno en runtime (como `T3CODE_DESKTOP_APP_USER_MODEL_ID` y `T3CODE_RELEASE_BASE_URL`).

**Por qué A.** En B la identidad tiene tres dueños: el entorno de CI, el bundler y el entorno de runtime. Quien llama (scripts, tests, el launcher de install.sh, `vp dev`) tiene que saber inyectarla, y cuando no lo hace cae en los defaults de T3, o sea `~/.t3` y `t3code.service`: justo la colisión que queremos evitar. Además cada literal igual necesita un `?? default`, así que el diff contra upstream no se achica. En A hay un archivo nuevo que nunca entra en conflicto, y los cambios en los sitios de uso son de una línea. Un merge de upstream sólo choca si upstream edita esa misma línea.

### Flujo

```mermaid
flowchart LR
  D[Distribution<br/>packages/shared] --> SRV[server/CLI<br/>os-jank, cli/config, serviceProtocol,<br/>bootService, serviceLauncher, install/uninstall/update,<br/>npmRelease, httpCors, terminal strip,<br/>AnalyticsService, binCli/binMain]
  D --> SH[shared<br/>cliRelease, codexAuthHandoff]
  D --> DSK[desktop runtime<br/>StatePaths, UserData, Environment,<br/>AppIdentity, ElectronProtocol, CliShim,<br/>CliCommand, BackendConfiguration, Wsl,<br/>StartupRecovery, DesktopUpdates mac]
  D --> BLD[build<br/>build-desktop-artifact: appId, productName,<br/>executable, staged name, schemes, publish repo,<br/>TCC strings, LICENSE; build-cli-archive LICENSE]
  D --> WEB[web<br/>branding.ts, desktopUpdate.logic]
  D --> SCR[smoke-desktop-app, smoke-cli-archive]
  LIT[literales verificados por tests<br/>install.sh/.ps1, installer.nsh, metainfo r4code,<br/>brand-assets, manifest]
```

### Identificadores T3 → R4Code

| Qué                                                     | T3 (upstream)                                                       | R4Code                                                                        | Sitio (base `a8860fa47`)                                                                                      |
| ------------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| appId / bundle / GUID NSIS                              | `com.t3tools.t3code`                                                | `io.github.ram4dev.r4code`                                                    | `scripts/build-desktop-artifact.ts:66`                                                                        |
| productName                                             | `T3 Code (Beta)`                                                    | `R4Code (Beta)`                                                               | `apps/desktop/package.json:47`, build `:2793-2797`                                                            |
| Nombre de paquete staged (deb, dir NSIS, caché updater) | `t3code`                                                            | `r4code`                                                                      | build `:4091`                                                                                                 |
| Ejecutable Linux / artifactName                         | `t3code` / `T3-Code-…`                                              | `r4code` / `R4Code-…`                                                         | build `:2831,2973,2993-2996`                                                                                  |
| `.desktop` runtime / StartupWMClass                     | `com.t3tools.T3Code[.Development]`                                  | `io.github.ram4dev.R4Code[.Development]`                                      | `DesktopEarlyElectronStartup.ts:33-34`, build `:2987`                                                         |
| Metainfo                                                | `com.t3tools.t3code.metainfo.xml`                                   | archivo nuevo `io.github.ram4dev.r4code.metainfo.xml`                         | build `:2998-3003`                                                                                            |
| AUMID                                                   | `com.t3tools.t3code[.dev]`                                          | `io.github.ram4dev.r4code[.dev]`                                              | `DesktopEnvironment.ts:232-234`                                                                               |
| userData                                                | `t3code-v2` / `t3code-dev` (+ legados)                              | `r4code` / `r4code-dev`, sin legados                                          | `DesktopUserData.ts:42-65`, `DesktopLegacyLocalStorage.ts:24`                                                 |
| Home / stateDir                                         | `~/.t3` / `userdata`                                                | `~/.r4code` / `userdata`                                                      | `os-jank.ts:305`, `DesktopStatePaths.ts:19`                                                                   |
| Variable de home                                        | `T3CODE_HOME`                                                       | `R4CODE_HOME`                                                                 | lectores/escritores: ~35 sitios no-test (D3)                                                                  |
| Variables de servicio                                   | `T3_BOOT_SERVICE_UNIT`, `T3_SERVICE_LAUNCHER_CONTEXT`               | `R4CODE_BOOT_SERVICE_UNIT`, `R4CODE_SERVICE_LAUNCHER_CONTEXT`                 | `serviceProtocol.ts:14,19`, `serviceLauncher.ts:337-338`                                                      |
| Protocolo / origen renderer                             | `t3code[-dev]`                                                      | `r4code[-dev]`                                                                | `ElectronProtocol.ts:16-17`, `httpCors.ts:13`, build `:2930,2981`                                             |
| Procesos NSIS                                           | `T3 Code (Alpha\|Beta\|Nightly)`                                    | `R4Code (Beta)`                                                               | `apps/desktop/resources/installer.nsh:11-35`                                                                  |
| Shim / PATH                                             | `<home>/bin/t3`, `~/.local/bin/t3`                                  | `<home>/bin/r4code`, `~/.local/bin/r4code`                                    | `DesktopCliShim.ts:13,142-147`, `DesktopCliCommand.ts:30-36`, `cli/install.ts:76-80`, `cli/uninstall.ts`      |
| Servicio                                                | `t3code.service`, `com.t3tools.t3code.service`, `t3code-<D>-<U>`    | `r4code.service`, `io.github.ram4dev.r4code.service`, `r4code-<D>-<U>`        | `bootService.ts:61-71`, `serviceLauncher.ts:879`                                                              |
| Repo de releases                                        | `pingdotgg/t3code`                                                  | `ram4-dev/r4code`                                                             | `cliRelease.ts:6`, build `:2735-2759` (default), `DesktopStartupRecovery.ts:23`, `install.sh`, `install.ps1`  |
| Versión publicada (server)                              | npm `t3`                                                            | sin consulta (`npmPackage: null`)                                             | `npmRelease.ts:66,90`                                                                                         |
| Íconos                                                  | `assets/{prod,nightly,dev}`                                         | `assets/r4code.{svg,ico}`, `r4code-1024.png`, `assets/r4code/web/*` (del WIP) | `scripts/lib/brand-assets.ts` (builds). `DesktopAssets.ts:63-74` sólo aplica sin empaquetar y no cambia (D17) |
| Handoff de auth de Codex                                | `t3code[-dev]://auth/codex`                                         | `r4code[-dev]://auth/codex`                                                   | `packages/shared/src/codexAuthHandoff.ts:68,78`                                                               |
| Comando raíz de la CLI (`--help`)                       | `t3`                                                                | `r4code`                                                                      | `apps/server/src/binCli.ts:65,73,82`, `binMain.ts`                                                            |
| Telemetría por defecto                                  | `ingest.t3.codes` + clave PostHog de T3                             | sin destino (`telemetry: null`)                                               | `apps/server/src/telemetry/AnalyticsService.ts:70-76`                                                         |
| Metadatos staged / deb                                  | homepage `t3.codes`, author `T3 Tools`, maintainer `hello@t3.codes` | repo GitHub, `ram4-dev`                                                       | build `:2977,4099-4103`                                                                                       |
| About                                                   | nombre + versión                                                    | nombre + versión + `Distribution.attribution` en `copyright`                  | `DesktopAppIdentity.ts:98-102`                                                                                |
| Textos de permisos macOS (TCC)                          | "T3 Code lets commands…"                                            | "R4Code lets commands…"                                                       | build `:2895-2925`                                                                                            |
| Web: nombre base, descarga, manifest, wordmark          | `T3 Code`, `t3.codes/download`, T3                                  | `R4Code`, releases de GitHub, R4                                              | `apps/web/src/branding.ts:22,33`, `public/manifest.webmanifest`, `T3Wordmark.tsx`, `T3AppIcon.tsx`            |
| Repo de releases (web, fallback)                        | `pingdotgg/t3code`                                                  | `ram4-dev/r4code`                                                             | `apps/web/src/components/desktopUpdate.logic.ts` (`DEFAULT_DESKTOP_RELEASE_REPOSITORY`)                       |
| Repo que clona el triage                                | `pingdotgg/t3code`                                                  | `ram4-dev/r4code`                                                             | `apps/server/src/triage/TriageService.ts:19`                                                                  |

Se quedan igual a propósito: el binario interno y el archivo `t3-<v>-<plat>` dentro de `~/.r4code/runtime` y de nuestras releases (D11), la cookie de sesión (D9), los puertos (D15), el resto de `T3CODE_*` (D3), las claves de localStorage `t3code:*` (cada origen `r4code://app` tiene su propio storage) y la prosa "T3 Code" dentro de catálogos (Q1 A).

### Actualización del escritorio en macOS sin firma (Q5 C)

Comportamiento actual, verificado en el código: un build sin `--signed` sale firmado ad hoc (`build-desktop-artifact.ts:2837-2838`, `CSC_IDENTITY_AUTO_DISCOVERY=false` en `:4213-4220`). `DesktopUpdates` no distingue ese caso (`getAutoUpdateDisabledReason`, `DesktopUpdates.ts:351-375`). El `MacUpdater` de electron-updater 6.8.9 baja el zip, emite `update-downloaded` y recién en `quitAndInstall` le pasa el archivo a Squirrel.Mac (`MacUpdater.js:205-255`). Squirrel exige que el bundle nuevo cumpla el requisito designado del que corre, y en una firma ad hoc ese requisito es el cdhash, así que falla siempre. Resultado actual en una Mac: el usuario baja cientos de MB, toca "Reiniciar e instalar", `install` detiene los backends y los túneles SSH (`DesktopUpdates.ts:975-1000`), Squirrel emite `error`, `recoverFailedInstall` los vuelve a levantar y la UI muestra un error de firma con "reintentar". Es un bucle sin salida.

Comportamiento mínimo correcto (D21), con un solo punto de decisión en `DesktopUpdates`:

- `isManualMacInstall = environment.platform === "darwin" && !Distribution.macInstallsUpdates`.
- **Buscar** no cambia: consulta su feed (`app-update.yml` con `ram4-dev/r4code`, la política o el mock) y muestra la versión disponible y sus notas.
- **Descargar** no llama a electron-updater. Abre `distributionReleasePageUrl(availableVersion)` con `ElectronShell.openExternal` y devuelve `{ accepted: true, completed: false, state: { ...state, message } }` con el mensaje `This Mac build can't install updates by itself. Download R4Code <v> from <url> and replace the app.` El estado sigue en `available`, así que el botón vuelve a ofrecer la descarga. La web ya muestra ese `message` como toast (`getDesktopUpdateActionError`, `desktopUpdate.logic.ts:221-226`). El menú "Buscar actualizaciones…" (`DesktopApplicationMenu.ts:105`) y la pantalla de recuperación (`DesktopStartupRecovery.ts:234`) llaman al mismo `download`, así que heredan el comportamiento sin cambios.
- **Instalar** no se alcanza: `downloadedVersion` nunca se llena y `install` ya rechaza sin descarga instalable (`DesktopUpdates.ts:956-960`).
- **Clientes remotos**: `canInstallUpdates` pasa a `Option.isNone(disabledReason) && !isManualMacInstall` (`DesktopUpdates.ts:1410`). Ese valor llega como capacidad `desktopAppUpdate` del bootstrap (`DesktopBackendConfiguration.ts:882`) y la web y las dos apps móviles ya ocultan la actualización remota del escritorio cuando es `false` (`apps/mobile/src/features/settings/environment-maintenance.ts:29-33`, `apps/mobile-nitro/src/features/settings/EnvironmentSections.tsx:156-160`). Así ningún dispositivo remoto dispara un navegador en la Mac.
- Sin cambios de contrato, de web ni de catálogos. El mensaje es inglés plano, igual que los demás `message` que emite `DesktopUpdates`.
- Si `openExternal` falla, el resultado es el mismo y el mensaje ya trae la URL.

Cómo se comprueba en el criterio: R4Code `0.0.1` instalado en la Mac se abre con `T3CODE_DESKTOP_MOCK_UPDATES=1` y un mock que sirve `latest-mac.yml` de `0.0.2`. "Buscar actualizaciones" muestra `0.0.2`. "Descargar" abre `…/releases/tag/v0.0.2` (puede dar 404 hasta R1, lo que importa es la URL), aparece el toast, no se crea `~/Library/Caches/r4code-updater/pending` y ningún backend se reinicia. Después se actualiza a mano reemplazando el `.app` por el de `0.0.2` y se comprueba versión y datos.

### Qué pasa con el commit WIP `b0b4bb2ea`

Se revierte entero con `git revert` y se rehace lo mínimo. La simulación sin tocar el working tree (`git merge-tree --write-tree --merge-base=b0b4bb2ea HEAD 8e1bc4c8d`) sale sin conflictos, y el árbol resultante es idéntico a `a8860fa47` salvo `.humanlayer/`.

| Parte del WIP                                                                                                                                     | Destino                                                     | Motivo                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Íconos `assets/r4code.svg`, `r4code-1024.png`, `r4code.ico`                                                                                       | **Conservar** (se vuelven a agregar después del revert)     | Son archivos nuevos y no generan conflicto. Q1 A necesita ícono propio por TRADEMARK.md. Sirven de placeholder.                |
| Favicons web del WIP (`apps/web/public/{favicon.ico,favicon-16x16.png,favicon-32x32.png,apple-touch-icon.png,icon-192x192.png,icon-512x512.png}`) | **Conservar como archivos nuevos** en `assets/r4code/web/`  | Q1 A incluye favicon y manifest. Reubicados no pisan `apps/web/public` de upstream; el build los aplica vía `brand-assets.ts`. |
| Trazado R4 en `T3Wordmark.tsx` e import de `assets/r4code.svg` en `T3AppIcon.tsx`                                                                 | **Rehacer** (mismo contenido, después del revert)           | Son 2 archivos chicos de identidad visible (Q1 A).                                                                             |
| Idea de `distribution.ts`                                                                                                                         | **Rehacer** como objeto único con todos sus consumidores    | En el WIP sólo 6 archivos lo usaban, el resto eran literales y `HOME_ENV_VAR` no tenía consumidores.                           |
| Home, userData, appId, scheme, CLI, unidades de servicio, repo de releases                                                                        | **Rehacer** vía `Distribution`                              | En el WIP estaban a medias. Por ejemplo, el test de Lifecycle seguía en `T3CODE://` y la validación WSL esperaba `r4code`.     |
| Renombre del paquete server `t3`→`r4code` y `--filter` en workflows                                                                               | **Revertir**                                                | Rompe las claves deterministas `t3/…` (12 errores de typecheck, 246 archivos) y no hace falta para el paralelismo.             |
| Borrado de la migración de localStorage V1 y de perfiles                                                                                          | **Revertir** (se reemplaza por `legacyDesktopProfiles: []`) | Borrar ~600 líneas crea conflictos de modify/delete en cada merge. Con una lista vacía se logra lo mismo.                      |
| `installationOwner.ts` y el filtro en `AuthSessions.ts:192`                                                                                       | **Revertir** (Q2 A: no se rehace)                           | Es una decisión de permisos abierta. El filtrado retroactivo de sesiones persistidas se descarta en cualquier caso.            |
| Cookie `r4code_session`                                                                                                                           | **Revertir**                                                | El nombre ya va con el puerto o el hash del entorno (`auth/utils.ts:17-45`).                                                   |
| Recortes de `release.yml`/`release-desktop.yml` (relay, web, marketing, Discord) y tests borrados                                                 | **Revertir**                                                | En el fork no corren (gate de pingdotgg) y suman 743 líneas de conflicto. La publicación queda para Q5/R1.                     |
| `packaging/aur` renombrado (pkgver 0.0.0, sha vacíos)                                                                                             | **Revertir**                                                | No se publica AUR (Q5) y el workflow está condicionado.                                                                        |
| Catálogos i18n regenerados y prosa "T3 Code"→"R4Code" en ~250 archivos                                                                            | **Revertir**                                                | Depende de Q1. Además cambia los hashes de mensajes en 11 idiomas.                                                             |
| `R4CODE_*` parciales en scripts y workflows (CHANNEL, VERSION, APPLE_TEAM_ID…)                                                                    | **Revertir**                                                | Sólo cambian de nombre las variables de identidad (D3).                                                                        |

### Cómo se prueba (Q7: Mac primero, Linux en bwrap)

Las recetas exactas, con comandos y evidencia esperada, están en `05-spec-tecnica.md` ("Tabla CA → test"). Acá va la forma.

**Recorrido real en la Mac de Ramiro (lo ejecuta el coordinador en la Mac vinculada).** Cuenta propia de Ramiro, junto al T3 real abierto. Los builds `.app`/`.dmg` y el archivo de la CLI para `darwin-arm64` se hacen en la Mac, desde un checkout de esta rama. Antes de instalar se toma un snapshot de `~/.t3`, `~/Library/Application Support` y `~/Library/LaunchAgents`, y se repite después de cada etapa: instalar R4Code `0.0.1`, crear un proyecto en cada app, instalar la CLI y el servicio launchd de R4Code, comprobar la actualización (D21), actualizar a mano a `0.0.2`, desinstalar la CLI y el servicio, y borrar la app y los datos. Como T3 sigue vivo y escribe en `~/.t3`, el snapshot de `~/.t3` compara nombres y no fechas, y la prueba fuerte es otra: el título del proyecto de R4Code no aparece en la base de T3, `lsof` de los procesos de R4Code no muestra nada bajo `~/.t3`, y el PID de T3 y del servicio de T3 no cambian. `~/Library/LaunchAgents` se compara por hash y al final tiene que quedar idéntico al inicial.

**Linux en este host (automatizable, con bwrap).** El agente no tiene sudo, y T3 corre en vivo como `t3code.service` del usuario `agents`. Ya se probó acá: con `bwrap` y un HOME falso, `~/.t3` no se ve, las escrituras quedan en el sandbox y `systemctl --user` no llega al bus real (prototipo en el scratchpad de la sesión de diseño). Ahí se corren los E2E del AppImage y de la CLI de las dos variantes, con T3 compilado desde `a8860fa47` en el worktree hermano `issue1-base-a8860fa` y R4Code desde esta rama. Se lanza `bwrap --dev-bind / / --bind $SBX/home /home/agents --bind $SBX/tmp /tmp --ro-bind <artefactos> /opt/artifacts` sin variables `T3*`, `R4CODE_*`, `VITE_*`, `XDG_RUNTIME_DIR` ni `DBUS_SESSION_BUS_ADDRESS`, y adentro `xvfb-run -a`. El AppImage corre con `APPIMAGE_EXTRACT_AND_RUN=1`, porque en el sandbox no hay FUSE. Ni el servicio systemd ni el `.deb` se prueban en Linux: los cubren los tests de render (`bootService.test.ts`, `build-desktop-artifact.test.ts`), y el servicio real se prueba con launchd en la Mac. Nada de usuario `r4test`, y no se toca `~/.t3` ni `t3code.service` de `agents`.

**Arranque en frío.** En Linux con bwrap, 5 corridas por variante (T3 y R4Code) del escritorio y de la CLI, cada una con un HOME de sandbox nuevo. Escritorio: tiempo de pared de `smoke-desktop-app.ts` (spawn → thread del fixture visible por CDP), usando el script de cada worktree. CLI: desde el spawn del servidor hasta el primer HTTP 200 en `/`. Se reportan mediana y máximo. Como sin root no se puede vaciar el page cache, se registra como "perfil frío, caché de disco tibia". En la Mac se agrega, como dato, el primer arranque de R4Code. T3 no se mide en la Mac, porque abrir otro T3 con el real abierto sólo enfoca la instancia viva y no se debe tocar su perfil.

## Decisiones tomadas

- **D1 · Revertir el WIP y rehacer lo mínimo.** Evidencia: la simulación de revert sale limpia y deja el árbol igual a `a8860fa47`, y la tabla de arriba dice qué se conserva. Motivo: el diff contra upstream es un costo recurrente (el fork mergea upstream, ver `aedc1f5cd` y `f86386035`). El WIP toca 418 archivos y la propuesta ~45. Se usa revert y no reescritura de historia porque la rama puede estar pusheada.
- **D2 · Forma A (módulo `Distribution`).** Ver arriba. Un dueño, y quien llama sólo importa un nombre.
- **D3 · Variables de identidad propias y el resto sin cambios.** Evidencia: en este shell de agente, lanzado por T3, están `T3CODE_HOME=/home/agents/.t3`, `T3_BOOT_SERVICE_UNIT` y `T3_SERVICE_LAUNCHER_CONTEXT`. Las terminales filtran sólo `T3CODE_*` (`apps/server/src/terminal/Manager.ts:1745-1754`) y los procesos de proveedor no filtran nada. Si R4Code leyera `T3CODE_HOME`, abierto desde un agente o una herramienta de T3 usaría los datos vivos de T3. Y si R4Code escribiera `T3CODE_HOME=~/.r4code` en sus hijos, un `t3` lanzado por un agente de R4Code usaría los datos de R4Code. Por eso home y servicio usan `Distribution.env`, tanto al leer como al escribir: `cli/config.ts:142`, los subcomandos `app/pair/triage/trace/theme/browser`, `serviceLauncher.ts:337-349,1662-1680`, `bootService.ts:104-210,1460`, `serviceProtocol.ts:14-19,64-73`, el shim, `DesktopConfig.ts:40`, `DesktopBackendConfiguration.ts`, `DesktopWslEnvironment.ts`, `DesktopBackendManager.ts`, `DesktopEarlyElectronStartup.ts`, los smoke scripts e `install.sh/.ps1`. Las demás perillas (`T3CODE_PORT`, `T3CODE_LAN`, `T3CODE_MODE`…) no cambian de nombre. Residual aceptado: un R4Code arrancado dentro del árbol de procesos de T3 las hereda. Son perillas de configuración autenticada, no identidad, y la receta de prueba las quita.
- **D4 · Las terminales de R4Code filtran `R4CODE_*`** igual que T3 filtra `T3CODE_*`. Es una línea en `Manager.ts:1747` y mantiene la paridad con el motivo upstream.
- **D5 · Paquete staged `r4code`.** Evidencia: `app-builder-lib/out/appInfo.js:126-128` deriva `updaterCacheDirName = sanitizedName + "-updater"`, y el nombre staged también define el paquete deb y el directorio NSIS (`targetUtil.js:40-42`). Un solo campo separa la caché del actualizador, el `.deb` y la carpeta de instalación en Windows.
- **D6 · Protocolo `r4code[-dev]`.** Si los dos registraran `t3code`, `xdg-mime` y macOS entregarían los links de pairing al último que se registró. El origen del renderer sale de la misma constante, así que `DESKTOP_RENDERER_ORIGINS` (`httpCors.ts:13`) pasa a tomarla de `Distribution`.
- **D7 · No importar datos de T3.** La migración de BD V1→V2 sólo mira el mismo stateDir (`initializeV2Database.ts:43-104`), así que en `~/.r4code` no encuentra nada. Las migraciones de perfil Electron y de localStorage V1 leerían los perfiles `T3 Code (Alpha)`/`t3code` de T3. Se desactivan con `legacyDesktopProfiles: []`, sin borrar código.
- **D8 · Sin migraciones de esquema ni de datos.** No hay cambios de BD, así que el rollback a la versión anterior es trivial.
- **D9 · La cookie de sesión no cambia.** Ya incluye puerto o hash de entorno (`apps/server/src/auth/utils.ts:15-45`).
- **D10 · `apps/server/package.json` sigue llamándose `t3`, y los paquetes `@t3tools/*` no cambian.** El WIP rompió `effect(deterministicKeys)` al renombrarlo. Sólo es identidad de workspace y nadie lo ve.
- **D11 · Binario y archivos internos siguen como `t3`.** Viven dentro de `~/.r4code/runtime` y en nuestras propias releases, así que no colisionan. Sólo se renombran el launcher en PATH, el shim y el nombre del programa en `binCli.ts`/`binMain.ts`. Eso evita tocar `cliRelease.ts:14-43`, `build-cli-archive.ts` y los tests WSL que fallaron en el WIP.
- **D12 · Canales de update.** El escritorio usa por defecto `Distribution.releaseRepository` también en builds locales (sigue ganando `T3CODE_DESKTOP_UPDATE_REPOSITORY`/`GITHUB_REPOSITORY`, y `--mock-updates` para pruebas). La CLI saca repo y API de `Distribution` (`cliRelease.ts:6`). La consulta npm queda desactivada (`npmPackage: null` → sin release), así no se consulta el paquete `t3` de T3 ni un nombre que un tercero pueda ocupar. Consecuencia: en R4Code la UI no ofrece "actualizar servidor" vía npm. `r4code update` funciona, y el update del escritorio funciona solo en Linux y Windows; en macOS es manual (D21). El orden del feed en build pasa a ser: `T3CODE_DESKTOP_UPDATE_REPOSITORY`/`GITHUB_REPOSITORY` > `--mock-updates` > `Distribution.releaseRepository`, porque si el default ganara al mock, `--mock-updates` dejaría de funcionar.
- **D13 · Workflows y AUR sin cambios.** Evidencia: `release.yml:56` y `publish-aur.yml:40` exigen `pingdotgg/t3code`. Al agente le está prohibido publicar.
- **D14 · MIT y avisos.** `LICENSE` queda textual. Hoy sólo la empaqueta el deb: se agrega la LICENSE raíz a los recursos del escritorio en todas las plataformas y al archivo de la CLI, porque MIT exige el aviso en las copias redistribuidas. `third-party-licenses.json` y `TRADEMARK.md` no cambian.
- **D15 · Puertos sin cambio.** El escritorio y la CLI buscan un puerto libre desde 3773 (`DesktopApp.ts:255-263`, `cli/config.ts:470-476`).
- **D16 · Colisiones residuales aceptadas y documentadas:**
  - helper de captura en Linux (`$XDG_DATA_HOME/t3code`, D-Bus `com.t3tools.*`);
  - helper de dispositivo SSH `~/.t3/device` en hosts remotos;
  - caché de compilación V8 `<cache>/t3code` (direccionada por contenido);
  - prefijo del socket `t3code-<uid>` (el hash del stateDir difiere);
  - localStorage del navegador por origen si dos servidores intercambian puertos entre reinicios;
  - directorio de recuperación de backends `<appData>/t3code-backend-recovery`, compartido pero con registros separados por scope (`DesktopBackendRecovery.ts:20,199-286`);
  - políticas gestionadas (`ManagedPolicy`, `DesktopUpdatePolicy`) con las claves de T3: si un administrador definiera una política de T3 en la máquina, R4Code también la aplicaría (incluido un `feedUrl` de mirror). En la Mac de Ramiro no hay políticas;
  - textos traducidos que sugieren comandos `t3 …` (por ejemplo `DesktopHomeOwner.ts:99-122`). Siguen así hasta el pase de prosa de R1 (Q1 A). En R4Code el comando es `r4code`, y `docs/r4code/distribucion.md` lo advierte. Los mensajes en inglés de la CLI de administración sí cambian (D22).

  Ninguna afecta datos de instalación, actualizador ni desinstalación en la configuración real de F1. Se documentan y se corrigen si el tester las observa.

- **D17 · Tooling de desarrollo sin cambios.** `devHome` `<wt>/.t3`, `dev-runner`, el bundle id dev de `electron-launcher.mjs` y `setup-worktree` son sólo de desarrollo y siguen las convenciones de AGENTS.md.
- **D18 · Documentación.** Va en `docs/r4code/distribucion.md` y se enlaza desde F1 en `plan.md`. `docs/user` de upstream no se toca (costo de merge).
- **D19 · Recetas de prueba y medición.** Las de la sección anterior. Se compara contra T3 compilado desde el mismo commit base para que la única diferencia sea la identidad.
- **D20 · macOS con recorrido real y Windows por configuración.** macOS se prueba de verdad en la Mac de Ramiro (Q7). Windows se cubre con `scripts/build-desktop-artifact.test.ts` (appId, productName, nombre staged, NSIS), `bootService.test.ts` (render de la tarea) e `install.test.ts` (`install.ps1`). No hay hardware Windows disponible.

- **D21 · Update del escritorio en macOS manual y honesto (Q5 C).** Ver "Actualización del escritorio en macOS sin firma". Evidencia: firma ad hoc en `build-desktop-artifact.ts:2837-2838`, Squirrel sólo en `MacUpdater.quitAndInstall`, y el bucle actual de install → error → recover en `DesktopUpdates.ts:975-1000,1243-1262`. Motivo: es lo mínimo que consulta el feed propio, no baja nada que no pueda instalar, no corta el trabajo en curso y le dice al usuario qué hacer. Se descartó detectar la firma en runtime (`codesign`): Q5 C dice que nunca se firma, así que el dato es estático y su dueño es `Distribution`.
- **D22 · Los mensajes de la CLI de administración nombran `r4code`.** Los comandos que el código arma para que el usuario los copie en `cli/service.ts`, `cli/uninstall.ts`, `cli/update.ts`, `cli/install.ts`, `cloud/bootService.ts`, `cloud/servicePreflight.ts`, `cloud/pinnedRuntime.ts`, `serverOwnership.ts` y `serviceLauncher.ts` usan `Distribution.cliCommand`. Motivo: en esa máquina `t3 service uninstall` existe y actúa sobre el T3 real, así que una sugerencia `t3 …` en R4Code lleva a tocar la otra instalación. Son strings en inglés del servidor, sin catálogos. El resto de la prosa de la CLI queda para R1 (Q1 A).
- **D23 · Telemetría sin destino por defecto (Q3 A).** `ingestKey`/`ingestHost` pasan a ser opcionales con default `Distribution.telemetry`. Si falta alguno, `telemetryEnabled` da `false`. Quien quiera enviar a su propio PostHog puede definir explícitamente `T3CODE_TELEMETRY_HOST` y `T3CODE_TELEMETRY_KEY`. Desaparecen del código la clave y el host de T3.
- **D24 · Atribución en About, en inglés y sin traducir.** `Distribution.attribution` va en el `copyright` de `setAboutPanelOptions`. Es un aviso legal, como `LICENSE` y los avisos de terceros, que tampoco se traducen. No agrega mensajes a los catálogos (Q1 A).
- **D25 · Textos de permisos de macOS con el nombre propio.** Los `NS*UsageDescription` del build (`build-desktop-artifact.ts:2895-2925`) usan `Distribution.name`. macOS los muestra en el diálogo de permiso, y con Q5 C ese diálogo vuelve a aparecer en cada build: un prompt que dice "T3 Code" en la app R4Code confunde justo en una decisión de permisos. Viven en el build y no en catálogos.
- **D26 · Íconos.** `brand-assets.ts` apunta las entradas de escritorio (mac, linux, windows) y web de `production` y `nightly` a `assets/r4code*`. Las de `development` y las de iOS/Android no cambian (D17, Q6). `apps/web/public` tampoco cambia: en `vp dev` se ve el favicon de T3, y en builds (escritorio y archivo de la CLI) se aplica el de R4Code.
- **D27 · Scripts E2E en la carpeta de la tarea.** `linux-parallel.sh`, `cold-start.sh`, `sandbox.sh` y `mac-snapshot.sh` van en `.humanlayer/tasks/issue-1-instalacion-paralela/e2e/`, no en `scripts/`. Son pruebas de este host y de esta entrega, y no cumplen la vara de test permanente de `15_testing.md`.
- **D28 · Q2 A sin código.** "Sólo el dueño administra" ya se cumple con el modelo vigente: los RPC de mantenimiento exigen `environment:maintain`, el pairing exige `access:write`, y los comandos de instalación sólo los puede correr el usuario del SO (y se niegan bajo `sudo` como root). Se documenta y se cubre con los tests existentes. `installationOwner.ts` del WIP se revierte.
- **D29 · Sin dominio, relay ni Clerk (Q4 A), y sin app móvil propia (Q6 A).** Los builds de R4Code salen sin `T3CODE_RELAY_URL`/`CLERK_*`, así que Connect queda apagado. No se usa `.env` con valores de `.env.example`, y un check sobre el bundle del servidor confirma que no aparecen `relay.t3.codes`, `clerk.t3.codes` ni `ingest.t3.codes`. La app móvil de T3 se conecta al servidor de R4Code por LAN o Tailscale con `r4code pair`.

### Recorrido de superficies (AGENTS.md "Hit every surface")

| Superficie                                  | Decisión                                                                                                                                                                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Puntos de entrada (chat, Settings, palette) | Sin cambios de comportamiento. Cambian el nombre y el ícono (Q1 A). El update del escritorio en macOS sigue D21 en los tres puntos: botón de la web, menú y pantalla de recuperación.                                     |
| Clientes                                    | Escritorio y web servida localmente: identidad. Móvil: sin cambios de código (Q6 A). Ya oculta la actualización remota del escritorio cuando `desktopAppUpdate` es `false`, y eso cubre D21. Prosa de client-runtime: R1. |
| Proveedores                                 | Sin cambios. Los hijos heredan `R4CODE_HOME` igual que hoy heredan `T3CODE_HOME` (paridad).                                                                                                                               |
| Agentes / MCP                               | Sin capacidades nuevas.                                                                                                                                                                                                   |
| Contratos                                   | Sin cambios de wire (Q2 A, D21 usa campos existentes).                                                                                                                                                                    |
| Estados reversibles                         | Instalar/desinstalar (escritorio, CLI, servicio) y actualizar: cada uno con su prueba.                                                                                                                                    |
| Modos de conexión                           | Local, LAN y Tailscale sin cambios. Relay apagado (Q4).                                                                                                                                                                   |
| Idiomas                                     | Sin copy nuevo en catálogos (Q1 A). El mensaje de D21, la atribución (D24) y los textos TCC (D25) son strings fuera de catálogo.                                                                                          |
| Docs                                        | `docs/r4code/distribucion.md`.                                                                                                                                                                                            |

## Design Questions

### Q1 · Alcance del rebrand visible en F1

TRADEMARK.md exige que un fork distribuido reemplace nombre, íconos y wordmark de T3, y permite una atribución textual ("fork no oficial basado en T3 Code"). La prosa dentro de la app dice "T3 Code" en ~166 strings del catálogo web, 33 de escritorio y muchos mensajes del servidor. Los catálogos se indexan por hash del texto en inglés (`docs/internals/14_i18n.md`).

- **A · Superficies de identidad ahora, prosa antes del primer release público.** Cambian nombre de app, título de ventana, About, instalador, `.desktop`, notificaciones, íconos, favicon/manifest, `T3Wordmark`/`T3AppIcon` en la UI, los links de descarga y recuperación, la CLI, y se agrega el aviso de fork no oficial en About. La prosa se reemplaza en R1 con un post-proceso de bundle (web, main del escritorio, server) que no toca catálogos. Trade-off: hasta R1, dentro de la app se lee "T3 Code". Ventana, ícono y dock sí distinguen las dos apps.
- **B · Igual que A, con el post-proceso de bundle ya en F1.** Trade-off: suma una pieza de build con riesgo de reemplazos indebidos (atribución, "T3 Connect", textos en código) que hay que probar ahora. En `vp dev` la prosa sigue diciendo "T3 Code".
- **C · Renombre completo en el código fuente (como el WIP).** Trade-off: unos 250 archivos y 11 catálogos regenerados. Las traducciones caen a inglés hasta re-traducir, y hay conflictos en casi cada merge de upstream.

**Recommendation: A.** Cumple TRADEMARK en lo que identifica al producto y separa las dos instalaciones, con el diff más chico. La prosa sólo importa cuando hay distribución pública, que es R1.

### Q2 · Qué significa "dueño del entorno" para administrar la instalación

Hoy no existe un rol de dueño. Pairing entrega por defecto `environment:maintain` (actualizar el servidor, confirmar el update del escritorio, señalar procesos) y `access:write` (emparejar y revocar). Los comandos de instalación de la CLI (`service`, `install`, `uninstall`, `update`) sólo exigen ser el usuario del SO. `docs/internals/04_environment-auth.md` justifica el default: `terminal:operate` ya equivale a ejecutar como ese usuario. H1 necesita administrar el host remoto desde la Mac.

- **A · Dueño = usuario del SO del host, más las sesiones que él delega con `environment:maintain`/`access:write`, sin cambiar el default de pairing.** Se documenta y queda sin código. Los roles finos llegan en A1. Trade-off: cualquier dispositivo emparejado con el grant por defecto puede actualizar el servidor, aunque ya podía ejecutar comandos como el usuario.
- **B · Pairing por defecto sin `environment:maintain`. El dueño lo delega a mano al crear el link, y las sesiones existentes conservan sus scopes.** Trade-off: toca contracts (`AuthStandardClientScopes`), el selector de scopes de pairing y sus tests. Recorta un permiso sin cerrar el equivalente por terminal.
- **C · `environment:maintain` sólo para sesiones bootstrap, filtrado también en sesiones persistidas (WIP).** Trade-off: cambia permisos ya otorgados en silencio e impide actualizar el host remoto desde la Mac (bloquea H1).

**Recommendation: A.** Es coherente con el modelo de seguridad vigente: la frontera real es el usuario del SO. No cierra puertas a A1, que es la entrega que define actores.

### Q3 · Telemetría de producto

Por defecto el servidor envía analítica a `https://ingest.t3.codes` con la clave PostHog de T3 (`apps/server/src/telemetry/AnalyticsService.ts:70-76`), salvo CI o `DO_NOT_TRACK`.

- **A · Apagada y sin destino en R4Code** (`telemetryDestination: null`) hasta tener uno propio. Trade-off: no hay métricas de uso ni de errores del producto.
- **B · Proyecto PostHog propio, con clave y host de R4Code.** Trade-off: requiere cuenta, posible costo y una política de privacidad que comunicar.
- **C · Mantener `ingest.t3.codes`.** Trade-off: manda datos de usuarios de R4Code a un tercero (T3 Tools) sin acuerdo.

**Recommendation: A.**

### Q4 · Dominio y relay (T3 Connect)

Los IDs del escritorio y del servicio, el script de instalación y los links dependen del dominio. Cambiar el appId después de publicar convierte la app en otra para macOS y Windows (se pierden permisos TCC y el GUID de NSIS cambia). El relay y Clerk se inyectan en build (`apps/server/vite.config.ts:154-156`). Sin esas variables, Connect queda apagado.

- **A · Sin dominio ni relay por ahora.** IDs bajo `io.github.ram4dev.r4code`, descargas e `install.sh` desde GitHub, acceso remoto por LAN o Tailscale. Los builds de R4Code salen sin URL de relay ni Clerk, y no se usa `.env.example` con `relay.t3.codes`. Trade-off: no hay túnel ni app web hospedada, y si después se compra dominio los IDs quedan con `io.github`.
- **B · Comprar dominio ahora y usarlo en los IDs (`<tld>.<dominio>.r4code`) y para `install.sh`; relay más adelante.** Trade-off: costo anual y DNS que mantener. Los IDs quedan definitivos desde el inicio.
- **C · Dominio y relay propio** (`infra/relay` en Cloudflare más Clerk). Trade-off: costo y operación permanentes, cuentas de Cloudflare y Clerk, y superficie de seguridad nueva.

**Recommendation: A.** Los IDs `io.github.<owner>` son válidos y estables sin gastar. El acceso remoto que necesita H1 ya funciona por Tailscale. Hay que confirmarlo antes del primer release público, porque el appId queda fijo desde ahí.

### Q5 · Firma de código y publicación de releases (escritorio, CLI y npm)

Sin firma, macOS no aplica auto-updates (Squirrel.Mac valida la firma), y los permisos de micrófono, notificaciones y accesibilidad se vuelven a pedir con cada build ad-hoc. Esto afecta a N1 y V2, y Ramiro usa una Mac. Windows sin certificado muestra SmartScreen. Linux no requiere firma.

- **A · F1 sin firma ni publicación** (builds locales y feeds mock). Antes de que la Mac sea el cliente diario (H1/N1/V2) se saca un Apple Developer ID (US$ 99/año). Windows queda sin certificado y Linux sin firma. El workflow de release propio y la publicación de la CLI (GitHub Releases, y npm con un nombre con scope si se quiere el aviso de update en la UI, ver D12) se hacen en R1. Trade-off: hasta entonces la Mac se actualiza a mano y la UI no ofrece actualizar el servidor.
- **B · Firmar macOS ya en F1.** Trade-off: el costo se adelanta y hay que configurar certificados y notarización en un CI que todavía no publica.
- **C · No firmar nunca** (ad-hoc). Trade-off: sin auto-update en macOS y con permisos que se vuelven a pedir en cada versión, lo que choca con la voz y el notch.

**Recommendation: A.**

### Q6 · Distribución móvil

Las apps móviles de T3 (stores, `com.t3tools.t3code`) se conectan a cualquier servidor compatible. Los universal links de `app.t3.codes` abren la app de T3.

- **A · Sin app móvil propia por ahora.** Se usa la app de T3 contra el servidor R4Code mientras el protocolo sea compatible, y se reabre cuando una entrega necesite cambios en móvil. Trade-off: en el teléfono aparece la marca T3, no hay funciones exclusivas de R4Code, y una divergencia de protocolo puede romper la compatibilidad.
- **B · Builds internos propios** (TestFlight y APK interno por EAS) con IDs `io.github.ram4dev.r4code`. Trade-off: cuenta Apple (compartida con Q5), proyecto EAS propio, y mantener los dos clientes, `apps/mobile` y `apps/mobile-nitro`.
- **C · Publicar en stores.** Trade-off: revisión, fichas, privacidad y costo de Google Play.

**Recommendation: A.**

### Q7 · Usuario de prueba para el servicio y el `.deb` en este host

El agente no tiene sudo. T3 vivo corre como `t3code.service` del usuario `agents`. Datos, escritorio, CLI, update y desinstalación del AppImage ya se pueden probar aislados con bwrap (prototipo verificado). `systemctl --user` y `dpkg` no se pueden aislar así.

- **A · bwrap para todo lo aislable, y servicio y `.deb` en un usuario Linux dedicado (`r4test`, con linger) que crea Ramiro.** Trade-off: requiere una acción manual con root. Es la única forma de probar el servicio real sin tocar el gestor de `agents`.
- **B · Todo en bwrap. Servicio y `.deb` sólo con tests unitarios (render de unit/plist/tarea) y la prueba real queda para la Mac o R1.** Trade-off: el criterio "instalar en un usuario de prueba" queda incompleto para el servicio.
- **C · Probar `r4code.service` en el usuario `agents` junto al `t3code.service` vivo**, con snapshot de `~/.config/systemd/user` antes y después. Trade-off: un bug de desinstalación o de nombre podría detener o reescribir el T3 que Ramiro está usando.

**Recommendation: A.**

## Resolved Design Questions

Respuestas de ram4-dev (2026-12-06, AskUserQuestion):

- **Q1 → A · Superficies de identidad ahora, prosa en R1.** Cumple TRADEMARK en lo que identifica al producto con el diff mínimo. Descartadas: post-proceso de prosa en F1 (B) y renombre completo en código (C, el WIP).
- **Q2 → A · Dueño = usuario del SO del host + sesiones delegadas con `environment:maintain`/`access:write`.** Sin cambio de código en pairing; se documenta en `docs/r4code/distribucion.md`. Roles finos en A1. Descartadas: pairing sin maintain (B) y sólo bootstrap (C, `installationOwner.ts` del WIP, que se revierte).
- **Q3 → A · Telemetría apagada y sin destino** hasta tener uno propio. Descartadas: PostHog propio (B), seguir con `ingest.t3.codes` (C).
- **Q4 → A · Sin dominio ni relay.** IDs `io.github.ram4dev.r4code`, descargas desde GitHub, remoto por LAN/Tailscale; builds sin URL de relay ni Clerk. Confirmar antes del primer release público.
- **Q5 → C · No firmar nunca (ad-hoc).** Elegido por el dueño en lugar de la recomendación A. Consecuencias que el diseño debe asumir: en macOS no hay auto-update aplicado por Squirrel.Mac; la actualización del escritorio en Mac es manual (el updater de R4Code consulta su propio feed y, si no puede instalar, lo indica y ofrece la descarga), y los permisos de macOS se vuelven a pedir tras cada build. Windows sin certificado. Publicación propia de releases queda para R1.
- **Q6 → A · Sin app móvil propia;** se usa la app de T3 contra el servidor R4Code mientras el protocolo sea compatible.
- **Q7 → Mac primero, en la cuenta de Ramiro.** El dueño pidió hacer la instalación real primero en la Mac («MacBook Air de Ramiro», entorno T3 vinculado con acceso completo) y eligió su propia cuenta, junto al T3 real: snapshot antes/después de `~/.t3`, `~/Library/Application Support` y `~/Library/LaunchAgents` para demostrar que T3 queda intacto; el servicio launchd de R4Code se instala y desinstala. En Linux se mantiene bwrap para las pruebas automatizadas aislables; no se usa el usuario `r4test` ni se toca `t3code.service` de `agents`.

## Patterns to follow

**Home del servidor.** Hoy `apps/server/src/os-jank.ts:302-308`:

```ts
if (!raw || raw.trim().length === 0) {
  return join(yield * HostProcess.HomeDirectory, ".t3");
}
```

Propuesto:

```ts
import { Distribution } from "@t3tools/shared/distribution";
// …
return join(yield * HostProcess.HomeDirectory, Distribution.homeDirName);
```

**Lectura de la variable de home.** Hoy `apps/server/src/cli/config.ts:142`:

```ts
t3Home: Config.String("T3CODE_HOME").pipe(Config.option, Config.map(Option.getOrUndefined)),
```

Propuesto (el campo interno conserva su nombre para no propagar el diff):

```ts
t3Home: Config.String(Distribution.env.home).pipe(Config.option, Config.map(Option.getOrUndefined)),
```

**Nombres del servicio.** Hoy `apps/server/src/cloud/bootService.ts:61-65`:

```ts
const BOOT_SERVICE_NAME = "t3code";
export const BOOT_SERVICE_LAUNCHD_LABEL = "com.t3tools.t3code.service";
```

Propuesto:

```ts
const BOOT_SERVICE_NAME = Distribution.slug;
export const BOOT_SERVICE_LAUNCHD_LABEL = `${Distribution.reverseDns}.service`;
```

**Perfil Electron sin legados de T3.** Hoy `apps/desktop/src/app/DesktopUserData.ts:42-45`:

```ts
const names = input.isDevelopment
  ? { current: "t3code-dev", legacy: "T3 Code (Dev)" }
  : { current: "t3code-v2", legacy: "T3 Code (Alpha)" };
```

Propuesto: `current` sale de `Distribution.userDataDir`. Los nombres legados salen de `Distribution.legacyDesktopProfiles`, y si la lista está vacía se omiten la inspección y la copia de `Local State`. El resto de la función y su error tipado quedan como están, al contrario de lo que hizo el WIP.

**Protocolo.** Hoy `apps/desktop/src/electron/ElectronProtocol.ts:16-17` y `apps/server/src/httpCors.ts:13` repiten `"t3code"`/`"t3code-dev"`. Propuesto: los dos leen `Distribution.scheme.production`/`.development`, y el build (`build-desktop-artifact.ts:2930,2981`) registra esos mismos valores.

**Tests.** Afirman contra `Distribution.x` en lugar del literal (por ejemplo `DesktopClerk.test.ts` con `setPath:userData:/tmp/app-data/${Distribution.userDataDir.development}`). Se agrega un único caso que diga explícitamente el contrato de paralelismo: ningún campo de `Distribution` es igual al valor de T3. Hoy ningún test lo afirma (research A, "Testing patterns").

---
task: issue-1-instalacion-paralela
type: tareas
base: 04-spec-funcional.md, 05-spec-tecnica.md
---

# Tareas · F1 instalación paralela

Para cada tarea, leer primero la fila de 05 §1.2 de los archivos que toca, la sección de 05 que se cita y los CA de 04. Toolchain en todos los comandos: `export PATH="$HOME/.local/share/r4code-toolchain/node_modules/.bin:$PATH"`. Los tests se corren dentro del paquete dueño. No correr checks de todo el repo. Ninguna tarea agrega campos a `Distribution`: su forma queda congelada en T2 (05 §1.1). Cada tarea termina con un commit `<tipo>(#1): …` y la línea `Co-Authored-By` de la sesión.

## Grupos acoplados (mismo implementador)

| Grupo                    | Tareas                          | Qué comparten                                                                                                                                                                                                                                                                                    |
| ------------------------ | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **G0 · base**            | T1 → T2                         | T2 crea la interfaz `Distribution` que usan todas. Se hace primero y se congela; las demás sólo la leen.                                                                                                                                                                                         |
| **G-A · servidor y CLI** | T3, T4, T5, T13                 | `cloud/bootService.ts`, `serviceLauncher.ts` y sus tests (T3 escribe variables, T4 nombres). `cli/update.test.ts` (T4 mensajes, T5 URLs de `cliRelease`). El contrato del launcher `r4code` lo escriben `install.sh` (T13) y `cli/install.ts`/`uninstall.ts`, y lo leen `pinnedRuntime.ts` (T4). |
| **G-B · escritorio**     | T8, T9, T10                     | `DesktopEnvironment.test.ts` (T8 rutas, T9 nombre/AUMID). `updatesTestHarness.ts` (T10) le pasa a `DesktopConfig` la variable de home que T8 renombra: si no se cambian juntos, los tests de updates podrían escribir en el home real.                                                           |
| Independientes           | T6, T7, T11, T12, T14, T15, T16 | Archivos propios. Sólo leen `Distribution`.                                                                                                                                                                                                                                                      |
| Ejecución                | T17, T18, T19                   | Corren sobre el resultado de todas. T17 y T19 los hace el agente primario o el coordinador.                                                                                                                                                                                                      |

Orden sugerido: T1 → T2 → (G-A ∥ G-B ∥ T6 ∥ T7 ∥ T11 ∥ T12 ∥ T14 ∥ T16) → T15 → T17 → T18 → T19.

---

### T1 · Revertir el WIP y rescatar los íconos

- **Archivos:** todo lo que tocó `b0b4bb2ea` (por el revert). Nuevos: `assets/r4code.svg`, `assets/r4code-1024.png`, `assets/r4code.ico`, `assets/r4code/web/{favicon.ico,favicon-16x16.png,favicon-32x32.png,apple-touch-icon.png,icon-192x192.png,icon-512x512.png}`.
- **Estado que escribe:** ninguno en runtime.
- **CA:** prepara CA-7 (íconos). Ver 03, "Qué pasa con el commit WIP".
- **Pasos:**
  1. `git revert --no-edit b0b4bb2ea`. La simulación de diseño salió sin conflictos; si aparece uno, parar y avisar.
  2. `git checkout b0b4bb2ea -- assets/r4code.svg assets/r4code-1024.png assets/r4code.ico`.
  3. `mkdir -p assets/r4code/web && for f in favicon.ico favicon-16x16.png favicon-32x32.png apple-touch-icon.png icon-192x192.png icon-512x512.png; do git show b0b4bb2ea:apps/web/public/$f > assets/r4code/web/$f; done`.
  4. Dos commits: `revert(#1): drop the unreviewed WIP rebrand` y `chore(#1): keep the R4Code icon placeholders`.
- **Verificación:** `git diff --stat a8860fa47 HEAD -- . ':!.humanlayer'` lista sólo los 9 archivos de `assets/`. `git status` limpio.
- **Depende de:** nada.

### T2 · Módulo `Distribution`

- **Archivos:** `packages/shared/src/distribution.ts` (nuevo), `packages/shared/src/distribution.test.ts` (nuevo), `packages/shared/package.json` (subpath `./distribution`).
- **Estado que escribe:** la identidad (único dueño). Forma exacta en 03, "Forma A", y 05 §1.1.
- **CA:** CA-3, CA-5.
- **Tests nuevos** (`distribution.test.ts`):
  - "no identity field equals the T3 value": tabla literal de T3 (`T3 Code`, `t3code`, `t3`, `.t3`, `T3CODE_HOME`, `T3_BOOT_SERVICE_UNIT`, `T3_SERVICE_LAUNCHER_CONTEXT`, `T3CODE_`, `com.t3tools.t3code`, `com.t3tools.T3Code`, `t3code-v2`, `t3code-dev`, `pingdotgg/t3code`, `t3`) comparada campo por campo.
  - "starts empty: no legacy desktop profiles".
  - "builds the release page URL" (`distributionReleasePageUrl("0.0.2")`).
- **Verificación:** `cd packages/shared && pnpm exec vp test run src/distribution.test.ts && pnpm exec vp run typecheck`.
- **Depende de:** T1.

### T3 · Servidor: home y variables de identidad (G-A)

- **Archivos:** `apps/server/src/{os-jank.ts,cli/config.ts,cli/app.ts,cli/pair.ts,cli/triage.ts,cli/trace.ts,cli/theme.ts,cli/browser.ts,cloud/serviceProtocol.ts,terminal/Manager.ts}`, las líneas de entorno de `serviceLauncher.ts` (334-349, 1662-1680) y de `cloud/bootService.ts` (104-210, 1460), y sus tests.
- **Estado que escribe:** las variables `R4CODE_HOME`, `R4CODE_BOOT_SERVICE_UNIT` y `R4CODE_SERVICE_LAUNCHER_CONTEXT` en los procesos hijos y en las definiciones del servicio.
- **CA:** CA-4, CA-10, y parte de CA-2 y CA-11.
- **Spec:** 05 §1.2 (filas de esos archivos), §3 "Aislamiento por entorno". 03 D3 y D4.
- **Tests:** actualizar los existentes para que afirmen contra `Distribution.*`. Nuevos: `cli/config.test.ts` › "reads R4CODE_HOME and ignores T3CODE_HOME" y `terminal/Manager.test.ts` › "strips R4CODE_ variables".
- **Verificación:** `cd apps/server && pnpm exec vp test run src/os-jank.test.ts src/cli/config.test.ts src/cli/app.test.ts src/cli/pair.test.ts src/terminal/Manager.test.ts src/cloud/bootService.test.ts src/serviceLauncher.test.ts && pnpm exec vp run typecheck`; `git grep -n 'T3CODE_HOME\|T3_BOOT_SERVICE_UNIT\|T3_SERVICE_LAUNCHER_CONTEXT' -- apps/server/src ':!*.test.ts'` sin salida.
- **Depende de:** T2.

### T4 · Servidor: nombres de servicio, launcher y mensajes de administración (G-A)

- **Archivos:** `apps/server/src/{cloud/bootService.ts (61-71, 306-317),serviceLauncher.ts (207, 879),cli/install.ts,cli/uninstall.ts,cli/update.ts,cli/service.ts,cloud/servicePreflight.ts,cloud/pinnedRuntime.ts,serverOwnership.ts,binCli.ts,binMain.ts}` y sus tests.
- **Estado que escribe:** la unidad `r4code.service`, el label `io.github.ram4dev.r4code.service`, la tarea `r4code-<D>-<U>`, `%LOCALAPPDATA%\r4code\` y el launcher `~/.local/bin/r4code`.
- **CA:** CA-9, CA-11, CA-12, CA-18, y parte de CA-16.
- **Spec:** 05 §1.2 y CHK-CMD (§7). 03 D11 (el binario interno sigue llamándose `t3`) y D22.
- **Tests:** actualizar `bootService.test.ts`, `serviceLauncher.test.ts`, `install.test.ts`, `uninstall.test.ts`, `update.test.ts` (comando de reintento `r4code update …`), `service.test.ts`, `servicePreflight.test.ts` y `pinnedRuntime.test.ts`.
- **Verificación:** `cd apps/server && pnpm exec vp test run src/cloud/bootService.test.ts src/serviceLauncher.test.ts src/cli/install.test.ts src/cli/uninstall.test.ts src/cli/update.test.ts src/cli/service.test.ts src/cloud/servicePreflight.test.ts src/cloud/pinnedRuntime.test.ts && pnpm exec vp run typecheck`, más CHK-CMD.
- **Depende de:** T2 y T3 (mismos archivos; hacer T3 antes).

### T5 · Canales de release en shared y servidor (G-A)

- **Archivos:** `packages/shared/src/cliRelease.ts`, `apps/server/src/cloud/npmRelease.ts`, `apps/server/src/triage/TriageService.ts` y tests.
- **Estado que escribe:** ninguno persistente. Cambia el origen de descargas y el resultado de `serverGetNpmRelease`.
- **CA:** CA-16, CA-17.
- **Spec:** 05 §1.2 (filas de esos archivos). 03 D12.
- **Tests:** `cliRelease.test.ts` con URLs `ram4-dev/r4code`. Nuevo: `npmRelease.test.ts` › "reports no release without an npm package" (no ejecuta `npm` ni HTTP). Ajustar `TriageService.test.ts` y, si afirma URLs, `update.test.ts`.
- **Verificación:** `cd packages/shared && pnpm exec vp test run src/cliRelease.test.ts && pnpm exec vp run typecheck`; `cd apps/server && pnpm exec vp test run src/cloud/npmRelease.test.ts src/triage/TriageService.test.ts src/cli/update.test.ts && pnpm exec vp run typecheck`.
- **Depende de:** T2 y T4 (`update.test.ts`).

### T6 · Telemetría sin destino

- **Archivos:** `apps/server/src/telemetry/AnalyticsService.ts`, `AnalyticsService.test.ts`.
- **Estado que escribe:** ninguno. Sólo decide si se envía.
- **CA:** CA-20.
- **Spec:** 05 §1.4. 03 D23.
- **Tests nuevos:** "sends nothing without a telemetry destination" (sin `T3CODE_TELEMETRY_*`, ningún request HTTP, aun sin `DO_NOT_TRACK`) y "sends to an explicit destination" (con host y key, el batch va a ese host).
- **Verificación:** `cd apps/server && pnpm exec vp test run src/telemetry/AnalyticsService.test.ts && pnpm exec vp run typecheck`; `git grep -n 'ingest.t3.codes\|phc_' -- apps/server/src` sin salida.
- **Depende de:** T2.

### T7 · Esquemas URL propios en runtime

- **Archivos:** `apps/desktop/src/electron/ElectronProtocol.ts`, `apps/server/src/httpCors.ts`, `packages/shared/src/codexAuthHandoff.ts` y sus tests (`ElectronProtocol.test.ts`, `codexAuthHandoff.test.ts`, `apps/server/src/auth/EnvironmentAuth.test.ts`, y `apps/server/src/ws.test.ts` si afirma `t3code://app`).
- **Estado que escribe:** el origen del renderer `r4code://app` y el link de handoff `r4code://auth/codex`.
- **CA:** CA-6.
- **Spec:** 05 §1.2. 03 D6.
- **Verificación:** `cd apps/desktop && pnpm exec vp test run src/electron/ElectronProtocol.test.ts && pnpm exec vp run typecheck`; `cd packages/shared && pnpm exec vp test run src/codexAuthHandoff.test.ts`; `cd apps/server && pnpm exec vp test run src/auth/EnvironmentAuth.test.ts src/ws.test.ts && pnpm exec vp run typecheck`.
- **Depende de:** T2.

### T8 · Escritorio: rutas, perfil, shim y variables (G-B)

- **Archivos:** `apps/desktop/src/app/{DesktopConfig,DesktopStatePaths,DesktopUserData,DesktopLegacyLocalStorage,DesktopCliShim,DesktopCliCommand}.ts`, `apps/desktop/src/backend/{DesktopBackendConfiguration,DesktopBackendManager}.ts`, `apps/desktop/src/wsl/DesktopWslEnvironment.ts` y tests (incluidas las rutas en `DesktopEnvironment.test.ts`).
- **Estado que escribe:** `~/.r4code/{userdata,dev,bin/r4code}`, `<appData>/r4code[-dev]`, el enlace `~/.local/bin/r4code` y `R4CODE_HOME` en el backend.
- **CA:** CA-2, CA-3, CA-4, CA-9.
- **Spec:** 05 §1.2 y §2. 03 D7 y "Perfil Electron sin legados de T3" (Patterns).
- **Tests:** actualizar `DesktopUserData.test.ts` (los casos de copia de `Local State` desde T3 pasan a afirmar que no se copia), `DesktopCliShim.test.ts`, `DesktopCliCommand.test.ts`, `DesktopBackendConfiguration.test.ts`, `DesktopBackendManager.test.ts`, `DesktopWslEnvironment.test.ts`, `DesktopEnvironment.test.ts` (rutas) y `DesktopAppIdentity.test.ts` (perfil). Nuevo: `DesktopUserData.test.ts` › "does not inspect or copy T3 profiles".
- **Verificación:** `cd apps/desktop && pnpm exec vp test run src/app/DesktopUserData.test.ts src/app/DesktopCliShim.test.ts src/app/DesktopCliCommand.test.ts src/app/DesktopEnvironment.test.ts src/app/DesktopAppIdentity.test.ts src/backend/DesktopBackendConfiguration.test.ts src/backend/DesktopBackendManager.test.ts src/wsl/DesktopWslEnvironment.test.ts src/updates/DesktopUpdates.test.ts && pnpm exec vp run typecheck`. Incluye `DesktopUpdates.test.ts` por el acople con el harness. `git grep -n 'T3CODE_HOME' -- apps/desktop/src ':!*.test.ts'` sin salida.
- **Depende de:** T2.

### T9 · Escritorio: identidad visible (G-B)

- **Archivos:** `apps/desktop/src/app/{DesktopEnvironment,DesktopEarlyElectronStartup,DesktopAppIdentity,DesktopStartupRecovery}.ts` y tests.
- **Estado que escribe:** el nombre de app `R4Code <etapa>`, AUMID, `.desktop` de runtime, el `copyright` del About y la URL de recuperación.
- **CA:** CA-5, CA-7.
- **Spec:** 05 §1.2. 03 D24.
- **Tests:** actualizar `DesktopEnvironment.test.ts` (displayName, AUMID), `DesktopEarlyElectronStartup.test.ts` y `DesktopStartupRecovery.test.ts`. Nuevo: `DesktopAppIdentity.test.ts` › "shows the unofficial fork attribution in About".
- **Verificación:** `cd apps/desktop && pnpm exec vp test run src/app/DesktopEnvironment.test.ts src/app/DesktopEarlyElectronStartup.test.ts src/app/DesktopAppIdentity.test.ts src/app/DesktopStartupRecovery.test.ts && pnpm exec vp run typecheck`.
- **Depende de:** T8 (mismo test).

### T10 · Update del escritorio en macOS sin firma (G-B)

- **Archivos:** `apps/desktop/src/updates/DesktopUpdates.ts`, `updatesTestHarness.ts` (fake de `ElectronShell`; las variables de home del harness pasan a `R4CODE_HOME`), `DesktopUpdates.test.ts`, y la layer que provee `DesktopUpdates` si hay que sumarle `ElectronShell`.
- **Estado que escribe:** `desktopState.canInstallUpdates` (en macOS manual queda en `false`). No escribe `updateStateRef` en la rama manual.
- **CA:** CA-15.
- **Spec:** 05 §1.3 y §3 "`openExternal`". 03 "Actualización del escritorio en macOS sin firma" y D21.
- **Tests nuevos** (con el harness; `platform: "darwin"` y feed fake que ofrece `0.0.2`):
  - "on macOS without self-install, download opens the release page and never downloads": el fake de shell recibe `https://github.com/ram4-dev/r4code/releases/tag/v0.0.2`, el fake de updater no recibe `downloadUpdate`, el resultado es `accepted: true, completed: false` con el mensaje, y el estado sigue en `available`.
  - "on macOS without self-install, the desktop is not remotely updatable": `canInstallUpdates` = `false`.
  - "on Linux, download still uses the updater".
- **Verificación:** `cd apps/desktop && pnpm exec vp test run src/updates/DesktopUpdates.test.ts src/updates/remoteUpdateFlow.test.ts src/updates/DesktopRemoteUpdates.test.ts src/app/DesktopStartupRecovery.test.ts && pnpm exec vp run typecheck`.
- **Depende de:** T8.

### T11 · Configuración de empaquetado e íconos

- **Archivos:** `scripts/build-desktop-artifact.ts`, `scripts/lib/brand-assets.ts`, `apps/desktop/package.json` (productName), `apps/desktop/resources/installer.nsh`, `apps/desktop/resources/linux/io.github.ram4dev.r4code.metainfo.xml` (nuevo; partir del de T3 y cambiar id, launchable `r4code.desktop`, nombre, URLs y developer), `scripts/build-desktop-artifact.test.ts`.
- **Estado que escribe:** la configuración de electron-builder: appId, nombres, esquemas, feed (`app-update.yml`), LICENSE e íconos.
- **CA:** CA-5, CA-6, CA-7, CA-8, CA-13.
- **Spec:** 05 §1.5. 03 D5, D12, D14, D25 y D26.
- **Tests:** actualizar los de publish config (env > mock > default) y los nombres de AppImage. Nuevos, en `build-desktop-artifact.test.ts`: "uses the R4Code package identity", "registers only r4code schemes", "names R4Code in macOS permission prompts", "bundles the root LICENSE on every platform", "defaults the update feed to ram4-dev/r4code" y "lets mock updates beat the default feed".
- **Verificación:** `cd scripts && pnpm exec vp test run --config ../vite.config.ts build-desktop-artifact.test.ts && pnpm exec vp run typecheck`; CHK-NSIS.
- **Depende de:** T1 (íconos) y T2.

### T12 · LICENSE en el archivo de la CLI y smoke scripts

- **Archivos:** `scripts/build-cli-archive.ts`, `scripts/build-cli-archive.test.ts`, `scripts/smoke-desktop-app.ts`, `scripts/smoke-cli-archive.ts`.
- **Estado que escribe:** el contenido del archivo de la CLI (agrega `LICENSE`). Los smoke scripts pasan `Distribution.env.home` a la app.
- **CA:** CA-8. Además habilita L2 (CA-23).
- **Spec:** 05 §1.2 (filas de esos archivos).
- **Tests:** nuevo `build-cli-archive.test.ts` › "includes the root LICENSE".
- **Verificación:** `cd scripts && pnpm exec vp test run --config ../vite.config.ts build-cli-archive.test.ts && pnpm exec vp run typecheck`.
- **Depende de:** T2.

### T13 · Instaladores `install.sh` / `install.ps1` (G-A)

- **Archivos:** `scripts/install.sh`, `scripts/install.ps1`, `scripts/install.test.ts`.
- **Estado que escribe:** `${R4CODE_HOME:-~/.r4code}/runtime/versions/<v>` y el launcher `<bin_dir>/r4code`, con el mismo formato que escribe `cli/install.ts` (T4).
- **CA:** CA-9, CA-10, CA-16.
- **Spec:** 05 §1.2 ("Literales verificados por tests"). 03 D3: `T3CODE_CHANNEL`, `T3CODE_VERSION`, `T3CODE_INSTALL_BIN_DIR` y `T3CODE_RELEASE_BASE_URL` no cambian de nombre.
- **Tests:** actualizar los existentes. Nuevos: "installs the r4code launcher next to t3" (con un `t3` previo en `bin_dir`, queda intacto) e "ignores T3CODE_HOME".
- **Verificación:** `cd scripts && pnpm exec vp test run --config ../vite.config.ts install.test.ts`; `sh -n scripts/install.sh`.
- **Depende de:** T4 (formato del launcher).

### T14 · Web: marca y links

- **Archivos:** `apps/web/src/branding.ts`, `apps/web/src/components/desktopUpdate.logic.ts`, `apps/web/src/components/T3Wordmark.tsx` y `T3AppIcon.tsx` (contenido de `git show b0b4bb2ea:<archivo>`), `apps/web/public/manifest.webmanifest` (`name`/`short_name`), `apps/web/src/components/desktopUpdate.logic.test.ts`.
- **Estado que escribe:** ninguno.
- **CA:** CA-7.
- **Spec:** 05 §1.2. 03 Q1 A y D26.
- **Tests:** nuevo `desktopUpdate.logic.test.ts` › "defaults release links to ram4-dev/r4code".
- **Verificación:** `cd apps/web && pnpm exec vp test run src/components/desktopUpdate.logic.test.ts && pnpm exec vp run typecheck`.
- **Depende de:** T1 y T2.

### T15 · Documentación de distribución

- **Archivos:** `docs/r4code/distribucion.md` (nuevo), `docs/r4code/plan.md` (link en la fila F1 o en "F1 · Identidad e instalación").
- **Estado que escribe:** ninguno.
- **CA:** CA-22. Además, la lista de rutas que usan CA-19 y CA-21.
- **Contenido** (secciones `##`, ver CHK-DOCS):
  - **Identidad:** tabla de 03, "Identificadores".
  - **Datos:** `~/.r4code/userdata` (base, `secrets`, `settings.json`, logs), `<appData>/r4code`, cachés.
  - **Instalar:**
    - macOS: dmg, apertura de un `.app` ad hoc (Privacidad y seguridad › Abrir igual, o `xattr -dr com.apple.quarantine`), permisos que se vuelven a pedir.
    - Linux: AppImage, `.deb`.
    - Windows: NSIS sin certificado (SmartScreen).
    - CLI: `install.sh` / `install.ps1` y "Agregar al PATH".
    - Servicio: `r4code service install`.
  - **Actualizar:** Linux/Windows automático; macOS manual (D21); `r4code update`.
  - **Desinstalar:** por plataforma, con la lista exacta de rutas.
    - macOS: `/Applications/R4Code (Beta).app`, `~/.r4code`, `~/Library/Application Support/r4code`, `~/Library/Caches/r4code-updater`, `~/Library/Caches/io.github.ram4dev.r4code*`, `~/Library/Preferences/io.github.ram4dev.r4code.plist`, `~/Library/Saved Application State/io.github.ram4dev.r4code.savedState`, `~/Library/HTTPStorages/io.github.ram4dev.r4code*`.
    - Linux: AppImage, `~/.local/share/applications/io.github.ram4dev.R4Code*.desktop`, `~/.local/share/io.github.ram4dev.R4Code`, `~/.config/r4code`, `~/.cache/r4code-updater`, `~/.r4code`.
    - Windows: desinstalador NSIS, `%APPDATA%\r4code`, `%LOCALAPPDATA%\r4code-updater`, `%USERPROFILE%\.r4code`.
  - **Residuales:** D16, con el aviso de que los mensajes `t3 …` en la UI de R4Code se leen como `r4code …`.
  - **Decisiones:** una subsección por pregunta, Q1 Marca, Q2 Administración, Q3 Telemetría, Q4 Dominio y Q4 Relay (separadas), Q5 Firma y publicación, Q6 Móvil, Q7 Prueba. Cada una con la decisión, el motivo y cuándo se revisa (antes del primer release público para dominio/appId, R1 para la prosa). MIT y TRADEMARK.
- **Verificación:** CHK-DOCS; `pnpm exec vp run check:changed` no reporta formato en esos archivos.
- **Depende de:** T4, T8, T11 (nombres definitivos). Se puede escribir en paralelo y ajustar al final.

### T16 · Scripts E2E

- **Archivos:** `.humanlayer/tasks/issue-1-instalacion-paralela/e2e/{sandbox.sh,drive-desktop.mjs,linux-parallel.sh,cold-start.sh,mac-snapshot.sh}`.
- **Estado que escribe:** sólo dentro de los sandboxes y del directorio de evidencia. Nunca en `/home/agents/.t3` ni en `t3code.service`.
- **CA:** habilita CA-1, 2, 3, 4, 6, 8, 9, 10, 14, 16, 18, 19 y 23.
- **Spec:** 05 §6 (`mac-snapshot.sh`), §7 (checks) y §8 (todo).
- **Reglas:** sólo se matan PIDs capturados con `$!`. `sandbox.sh` aborta si el `.t3` del sandbox resuelve al real.
- **Verificación:**
  - `sh -n` en cada `.sh`.
  - `node --check e2e/drive-desktop.mjs`.
  - Prueba de humo del sandbox: `sh e2e/sandbox.sh /tmp/…/sbx-smoke -- sh -c 'ls /home/agents/.t3 2>&1; touch ~/.r4code-probe; env | grep -c "^T3"'` debe fallar el `ls`, crear el probe en `sbx-smoke/home` y contar 0.
- **Depende de:** nada (se escribe en paralelo). Para ejecutarlo hacen falta T1–T14.

### T17 · Checks finales y revisión de UI (agente primario)

- **Archivos:** ninguno nuevo; correcciones menores si aparecen.
- **CA:** CA-7 (revisión de UI registrada) y cierre de verificación.
- **Pasos:**
  1. Typecheck de cada paquete (05 §9).
  2. `pnpm exec vp run check:changed`.
  3. CHK-CMD, CHK-NSIS y CHK-BUNDLE.
  4. Pasada integrada con `test-t3-app`: wordmark e ícono en el sidebar, ancho y angosto; título; favicon; Settings › Licencias. Con el proveedor `Replay (dev)`.
  5. Anotar la revisión de UI para el PR.
- **Depende de:** T1–T15.

### T18 · Ejecutar los E2E de Linux y la medición

- **Archivos:** ninguno en el repo. La evidencia va al scratchpad y se adjunta al PR.
- **CA:** CA-1, 2, 3, 4, 6, 8, 9, 10, 14, 16, 18, 19 (Linux), 20 (CHK-BUNDLE sobre el AppImage) y 23.
- **Pasos:**
  1. Builds T3: en `issue1-base-a8860fa` (worktree hermano), `pnpm install --frozen-lockfile`. AppImage `0.0.1` y archivo de la CLI `0.0.1` (receta de 05 §6 paso 1, con `--platform linux --target AppImage --arch x64` y `--platform linux --arch x64`).
  2. Builds R4Code: en un worktree descartable `git worktree add ../r4code-f1-build HEAD`, AppImage `0.0.1` y `0.0.2` y archivos de la CLI `0.0.1` y `0.0.2`. Todo a `$ART` fuera de `/home/agents`.
  3. `linux-parallel.sh` (05 §8).
  4. `cold-start.sh` para las cuatro variantes, 5 corridas cada una.
  5. Si R4Code supera a T3 en más de 20 % en mediana o en máximo, investigar y anotar la causa (CA-23).
  6. Borrar el worktree descartable.
- **Verificación:** `linux-parallel.log` con todos los pasos en `PASS`; `cold-start.csv` con 20 filas más mediana y máximo.
- **Depende de:** T16 y T1–T14.

### T19 · Recorrido real en la Mac (coordinador)

- **Archivos:** ninguno en el repo. La evidencia (`$E/evidence`, capturas) se sube al PR.
- **CA:** CA-1 a CA-19 en macOS. Lo central son CA-11 (launchd), CA-15 (update manual) y CA-19 (snapshots).
- **Pasos:** 05 §6, pasos 0–12, en la Mac vinculada y en la cuenta de Ramiro, junto al T3 real. Se usan `mac-snapshot.sh` (T16) y la lista de desinstalación de `distribucion.md` (T15).
- **Verificación:** todas las columnas "Evidencia esperada" cumplidas, y los `diff` del paso 12 vacíos o con cada línea explicada.
- **Depende de:** T15, T16, T17 y T18 (que Linux pase antes de tocar la Mac).

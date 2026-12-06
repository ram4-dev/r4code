# Review 1 (Opus, a8860fa47..165fcc64f)

## Bloqueantes

1. `packages/ssh/src/tunnel.ts:493,503,643-644,1069,1118-1127`: entornos SSH de R4Code usan `$HOME/.t3` remoto (runtime, server-runtime.json, `serve --base-dir ~/.t3`, pairing) y ejecutan `t3` del PATH remoto si la versión coincide. Arreglo: home/estado/runtime desde `Distribution.homeDirName`, binario `Distribution.cliCommand`.
2. `apps/server/src/cli/invocation.ts:170,197`: `T3CODE_CLI_PATH` heredado de T3 gana como launcher → `cli/service.ts:369-371` sugiere `~/.t3/bin/t3 ... --base-dir ~/.r4code`. Arreglo: aceptar el shim sólo si contiene el MARKER de R4Code.
3. `apps/web/src/lib/bootError.ts:3-5,32,368`: sugiere `t3 triage` / `npx t3 triage`, descarga en t3.codes, issues en pingdotgg. Arreglo: `Distribution.cliCommand`, `distributionReleasesUrl`, issues del repo propio, sin npx.
4. Comandos `t3 …` fuera de catálogo: `cli/up.ts:281,486-490,500`, `cli/pair.ts:588`, `cli/server.ts:86`, `cli/environment.ts:221`, `apps/web/src/versionSkew.ts:110,118` (`npx t3@<v>`). Arreglo: `Distribution.cliCommand`; sin sugerencia npm si `npmPackage` es null.
5. CA-4 hijos: `DesktopBackendConfiguration.ts:583-586` hereda el entorno; nada filtra `T3CODE_HOME`/`T3_BOOT_SERVICE_UNIT`/`T3_SERVICE_LAUNCHER_CONTEXT` ni inyecta `R4CODE_HOME`. Arreglo en `backendChildEnvPatch` + test.
6. `selfUpdate.test.ts:446`, `serverRuntimeState.test.ts:70,74,229,309` con literales `com.t3tools.t3code.service`/`t3code.service`: 2 fallan y los "allows …" (`:267-320`) pasan vacíos. Arreglo: usar las constantes BOOT_SERVICE_*.

## Menores

7. `cloud/serviceProtection.ts:13`: drop-in `90-t3code-protect.conf` compartido con T3. Arreglo: `90-${Distribution.slug}-protect.conf`.
8. `window/DesktopApplicationMenu.ts:105`, `DesktopStartupRecovery.ts:234-235` descartan `result.state.message` (aviso de update manual en macOS). Arreglo: `showMessageBox`.
9. Cambios sólo de comentarios/logs (`pinnedRuntime.ts:704,735,844`, `serviceLauncher.ts:131,268`, `invocation.ts:23,95,190,213`, `bootService.ts:139`, logs de `DesktopCliCommand`): revertir (D1, diff contra upstream).
10. Tests de CA-15 dentro de `describe("… under a managed policy")` en `DesktopUpdates.test.ts:713`: moverlos. (`export-brand-icons.ts` y el reformateo de `plan.md` se conservan: evitan pisar íconos y que `check:changed` marque el archivo.)

## CA sin evidencia todavía

CA-1, CA-14, CA-19, CA-23 (E2E de T16/T18 y M1 pendientes).

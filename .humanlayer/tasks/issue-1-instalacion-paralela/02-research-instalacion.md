---
date: 2026-12-06
git_commit: a8860fa47 (base) / b0b4bb2ea (WIP)
branch: agent/issue-1-f1-instalar-r4code-junto-a-t3-claude
repository: ram4-dev/r4code
topic: identidad de distribución, rutas, updates y administración de la instalación
type: research
tags: [desktop, server, cli, packaging, auth, release]
status: complete
---

# Research · síntesis

## Research Question

Preguntas 1–9 de [01-research-questions-instalacion.md](01-research-questions-instalacion.md).

## Research Methodology

Cuatro `rstack:factory-researcher` (Opus) en paralelo: A escritorio, B servidor/CLI/auth, C updates/releases/dominios sobre el worktree base `a8860fa47`; D describe el commit WIP `b0b4bb2ea` y corre typecheck/tests en HEAD.

## Summary

- **Identidad repartida, sin fuente única** ([A](02-research-a-desktop.md)). Runtime: `DesktopEnvironment.ts`, `DesktopUserData.ts`, `DesktopAppIdentity.ts`. Build: `scripts/build-desktop-artifact.ts` (appId `com.t3tools.t3code` fijo). Todos los canales (stable/nightly/preview) comparten appId, userData `t3code-v2`, `~/.t3/userdata`, lock de instancia, socket `sha256(stateDir)`, protocolo `t3code`, AUMID; sólo dev se separa.
- **Servidor/CLI** ([B](02-research-b-server.md)). Base: `--base-dir` > `T3CODE_HOME` > `t3Home` del escritorio > `~/.t3` (`apps/server/src/os-jank.ts:303-309`). Binario y paquete npm `t3`, launcher en `~/.local/bin`. Servicio con nombres fijos `t3code.service`, `com.t3tools.t3code.service`, `t3code-<DOMAIN>-<USER>` (`apps/server/src/cloud/bootService.ts:61-71`); una sola unidad por usuario y la CLI rechaza si sirve otro home.
- **Updates** ([C](02-research-c-updates.md)). Feed del escritorio: repo inyectado en build (`T3CODE_DESKTOP_UPDATE_REPOSITORY`/`GITHUB_REPOSITORY`). CLI/servidor: versión desde npm `t3` y binarios desde `pingdotgg/t3code` fijo (`packages/shared/src/cliRelease.ts:6`), redirigible con `T3CODE_RELEASE_BASE_URL`. `release.yml` sólo corre si `github.repository == 'pingdotgg/t3code'`. AUR `t3code-bin`.
- **Autorización**: no existe rol dueño; scopes por sesión. `AuthStandardClientScopes` (pairing) ya incluye `environment:maintain` y `access:write`; administrativo = estándar + `relay:configure` (bootstrap del escritorio, token dev). Los comandos de servicio/instalación de la CLI no usan sesión (basta el usuario del SO). Un cliente con `terminal:operate` ejecuta como el usuario del SO.
- **Commit WIP** ([D](02-research-d-wip.md)). Rebrand amplio a R4Code en 418 archivos (CLI `r4code`, `R4CODE_HOME`, `~/.r4code`, appId `io.github.ram4dev.r4code`, scheme `r4code://`, unidades de servicio, íconos únicos), `installationOwner.ts` (saca `environment:maintain` a sesiones no bootstrap), `distribution.ts` (6 constantes, usado en 6 archivos), AUR `r4code-*`, recorte de `release.yml` (relay, web, marketing, Discord), y borra la migración de localStorage V1. Estado: typecheck de `apps/server` falla (12 errores por claves `t3/…`), 11 tests fallan por nombres mezclados; quedan `T3CODE_*`, "T3 Code", `com.t3tools` en muchos sitios.

## Open Questions

- Medición de arranque: sólo existe `vp run profile:startup` (modo dev); no hay medición para artefactos empaquetados.
- Build local Linux: `vp run dist:desktop:linux` (AppImage + deb); CLI con `cli.ts build-exe` + `build-cli-archive.ts`. No se midió el tiempo de build.

---
task: issue-2-codex-realtime-probe
type: tareas
base: 04-spec-funcional.md, 05-spec-tecnica.md
---

# Tareas · V1 probe de llamada realtime de Codex

Reglas comunes: leer `AGENTS.md`, `docs/internals/17_scripts.md` y `docs/internals/15_testing.md`. No tocar `apps/server`, `packages/contracts`, `packages/client-runtime`, web, desktop ni mobile. No correr el probe en modo live ni apuntar `--codex-home` a un directorio con credenciales (Q2): los agentes solo usan `--mock`. `$SP` es un directorio absoluto fuera del repo (el scratchpad de la sesión). Antes de entregar: `pnpm exec vp run check:changed`.

## Grupos de implementación

| Grupo                                            | Tareas            | Motivo                                                                  |
| ------------------------------------------------ | ----------------- | ----------------------------------------------------------------------- |
| **Acoplado A** (un solo implementador, en orden) | T1 → T2 → T3 → T4 | todas escriben `ProbeRun` y usan la interfaz de `report.ts` que crea T1 |
| Independiente                                    | T5                | solo docs; puede ir en paralelo con A                                   |
| Pendiente del dueño                              | T6                | necesita el reporte live que el dueño publica en la issue #2            |

## T1 · Núcleo puro del reporte

- **Archivos:** `packages/effect-codex-app-server/test/examples/realtime-probe/report.ts`, `.../realtime-probe/report.test.ts`.
- **Estado que escribe:** define `PageEvent`, `RealtimeProbeReport` (`Schema`), `ProbeRun` y las funciones puras `sanitizeMessage`, `countAudioSections`, `deriveMeasurements`, `deriveVerdicts`, `toReport`.
- **CA:** CA-6 (saneado), CA-7.
- **Specs:** 05 § Forma de los datos, § Datos (tipos, reglas de `sanitizeMessage`, `deriveMeasurements`, tabla de `deriveVerdicts`), § Tests: qué se commitea; 04 CA-6, CA-7.
- **Hacer:** test con `@effect/vitest`, una `describe` por función con tablas `it.each`: filas de `sanitizeMessage` para cada patrón de 05 y el recorte a 300; filas de `deriveMeasurements` para muestra `ask`, muestra `barge-in`, evento sin par, evento de otra ronda, serie vacía (`n:0`, `null`) y p95 por rango más cercano. Sin `Date.now`/`performance.now` en el test.
- **Verificar:** `pnpm exec vp test run packages/effect-codex-app-server/test/examples/realtime-probe/report.test.ts` y `(cd packages/effect-codex-app-server && pnpm exec vp run typecheck)`.
- **Depende de:** nada.

## T2 · Probe headless contra el mock `ok`

- **Archivos:** `.../realtime-probe/main.ts`, `.../realtime-probe/mock.ts` (escenario `ok`), `.../realtime-probe/page.html` (adquisición de micrófono, oferta, modo `?auto=1`), `packages/effect-codex-app-server/package.json` (script `probe:realtime`, devDependency `playwright-core: 1.64.1`), `pnpm-lock.yaml` (vía `pnpm install`).
- **Estado que escribe:** `ProbeRun` (entorno, cuenta, intentos websocket y webrtc, `offerAudioSections`, `closedReason`, `sessionOutcome`).
- **CA:** CA-1, CA-2, CA-3, CA-4.
- **Specs:** 05 § Interfaces (CLI, Lanzamiento, Secuencia pasos 1–3, 5–7, 9 y 11, HTTP, Mock `ok`, Página primer punto), § Seguridad, § Archivos; 04 CA-1 a CA-4; patrón de arranque en `packages/effect-codex-app-server/test/examples/codex-app-server-probe.ts`; servidor HTTP y upgrade como `apps/server/src/server.ts` y `apps/server/src/ws.ts`.
- **Verificar:** desde `packages/effect-codex-app-server`, los cinco comandos de guardas y el bloque `--mock ok` + `jq` de 05 § Verificación; `test ! -e <ruta de CODEX_HOME impresa>`; typecheck del paquete.
- **Depende de:** T1 (acoplada).

## T3 · Acceso denegado y redacción de punta a punta

- **Archivos:** `.../realtime-probe/mock.ts` (escenario `denied`), `.../realtime-probe/main.ts` (mapeo de `realtime-error`/`timeout`, `502` saneado en `/offer`, veredictos `blocked`).
- **Estado que escribe:** `ProbeRun` (intento fallido, mensaje saneado).
- **CA:** CA-5, CA-6 (sobre archivos reales).
- **Specs:** 05 § Mock `denied`, § Datos (`deriveVerdicts`), § Seguridad (Reporte); 04 CA-5, CA-6, § Errores y estados vacíos.
- **Verificar:** bloque `--mock denied` + `jq` y el `rg` negativo sobre `$SP/mock-*.json` de 05 § Verificación; repetir `--mock ok` sin regresiones.
- **Depende de:** T2 (acoplada).

## T4 · Modo live para la corrida del dueño

- **Archivos:** `.../realtime-probe/main.ts` (turnos de texto antes y después, observación de herramienta, rechazo de aprobaciones, `thread/read`, techo de 30 min, recordatorio de `codex logout`), `.../realtime-probe/page.html` (guion de rondas, detector de nivel ≤ 10 Hz, eventos en lotes, "Colgar", "Reporte escrito").
- **Estado que escribe:** `ProbeRun` (eventos de página, rondas, continuidad).
- **CA:** código de CA-9 a CA-13 (se cierran en la Mac del dueño, no aquí).
- **Specs:** 05 § Secuencia pasos 4, 8, 10 y 11, § Página (todos los puntos), § Procedimiento del dueño; 04 CA-9 a CA-13, § Errores y estados vacíos.
- **Verificar (headless, sin credenciales):** typecheck; `--mock ok` y `--mock denied` siguen pasando sus `jq`; prueba efímera en `$SP` (no se commitea): servir `page.html` desde un stub que responde `502` a `/offer`, registra `/events` y responde `200 {done:true}` a `/hangup`; en Chromium headless (`playwright-core`, micrófono falso) apretar "Siguiente ronda" 9 veces y "Colgar", y comprobar los eventos `round` en orden (`ask`×5, `barge-in`×3, `tool-task`, `hangup`) y el texto "Reporte escrito". No correr live.
- **Depende de:** T3 (acoplada).

## T5 · Decisión escrita de capacidad

- **Archivos:** `docs/r4code/v1-codex-realtime.md` (nuevo), `docs/r4code/plan.md` (enlace en la fila V1 de la tabla de etapas).
- **Estado que escribe:** ninguno de código.
- **CA:** CA-8.
- **Specs:** 05 § Decisión de capacidad (secciones, matriz inicial, qué bloquea V2, reglas de protocolo), § Procedimiento del dueño (enlazar, no copiar); 03 § Decisiones tomadas 1–9 y § Resolved Design Questions como evidencia; 04 CA-8.
- **Hacer:** copiar la matriz de 05 con su evidencia; filas 5, 7, 9 y 12–19 con `pendiente del dueño` y el campo del reporte; veredictos por operación como `pendiente del dueño` salvo `negotiate`/`hangup` contra mock (`pass`, anotado "solo mock"). Sin datos personales, sin rutas de la Mac.
- **Verificar:** `rg -n 'pendiente del dueño' docs/r4code/v1-codex-realtime.md` lista esas filas; `rg -n 'v1-codex-realtime' docs/r4code/plan.md`; `pnpm exec vp run check:changed`.
- **Depende de:** nada (independiente de A).

## T6 · Completar la decisión con el reporte del dueño (pendiente del dueño)

- **Prerrequisito del dueño:** correr el procedimiento de 05 § Procedimiento del dueño y publicar el reporte en la issue #2 (CA-9 a CA-14).
- **Archivos:** `docs/r4code/v1-codex-realtime.md`.
- **Estado que escribe:** ninguno de código.
- **CA:** registro de CA-9 a CA-14.
- **Specs:** 05 § Decisión de capacidad, § Datos (significado de cada campo); 04 CA-9 a CA-14.
- **Hacer:** leer el comentario JSON de la issue #2 (`gh issue view 2 --repo ram4-dev/r4code --comments`); reemplazar cada `pendiente del dueño` por el valor del campo indicado (versión, tipo de auth y plan, n/mediana/p95, veredictos); completar Entorno con `environment`; marcar en "Qué bloquea V2" las filas activadas. Si la negociación falló, registrar el fallo de acceso con `account.authMode`, `account.planType`, `environment.codexVersion` y el `message` saneado. No copiar nada que no esté en el reporte.
- **Verificar:** `rg -n 'pendiente del dueño' docs/r4code/v1-codex-realtime.md` sin resultados; `pnpm exec vp run check:changed`.
- **Depende de:** T5 y la corrida del dueño.

## Cobertura

| CA                     | Verificación                                | Tarea                      |
| ---------------------- | ------------------------------------------- | -------------------------- |
| CA-1, CA-2, CA-3, CA-4 | comandos de 05 § Verificación               | T2                         |
| CA-5                   | `--mock denied` + `jq` + `rg`               | T3                         |
| CA-6                   | `report.test.ts` + `rg` sobre reportes      | T1, T3                     |
| CA-7                   | `report.test.ts`                            | T1                         |
| CA-8                   | `rg` sobre docs + `check:changed`           | T5                         |
| CA-9 a CA-13           | procedimiento del dueño, campos del reporte | T4 (código), T6 (registro) |
| CA-14                  | comentario en la issue #2                   | T6                         |

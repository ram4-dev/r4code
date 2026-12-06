---
task: issue-2-codex-realtime-probe
type: spec-tecnica
base: 03-design-discussion-codex-realtime.md, 04-spec-funcional.md
codex: codex-cli 0.174.0 (/home/agents/.local/bin/codex en OVH)
---

# Spec técnica · V1 probe de llamada realtime de Codex

## Forma de los datos

El único estado es la **corrida del probe** (`ProbeRun`). Cruza dos límites: probe ↔ app-server (JSON-RPC por stdio) y probe ↔ página (HTTP en `127.0.0.1`).

- **Forma A, descartada: la página es dueña de la llamada.** La página hace `getUserMedia` + `RTCPeerConnection`, calcula las métricas y arma el reporte; el probe solo reenvía la oferta. Los eventos del app-server (`error`, `closed`, turnos, ítems) quedan en el probe y las métricas en la página: dos dueños, una fusión al final y una página que tiene que conocer el protocolo de Codex.
- **Forma B, elegida: el probe es dueño de `ProbeRun` y la página es tonta.** La página solo expone lo que posee la Mac (micrófono, parlantes, WebRTC) y manda eventos crudos con su reloj (`performance.now()`). El probe guarda intentos, eventos y continuidad, deriva tiempos y veredictos con funciones puras y escribe el reporte. La página no sabe nada de Codex y el app-server nada de la página. Un solo dueño por estado; quien llama (la página) sabe lo mínimo.

Segundo límite, tipado de requests realtime:

- **Descartada:** agregar `thread/realtime/{start,stop}` a `ManualClientRequests` del generador. Obliga a escribir a mano la forma 0.174 en un generador fijado en 0.159 y cambia la superficie de un paquete que usa `apps/server`.
- **Elegida:** esquemas `Schema` locales en el probe + `client.raw.request`; las 11 notificaciones ya están tipadas en el paquete. V2 será dueño del tipado y del bump de `UPSTREAM_REF`.

Separación interna: `report.ts` es puro (tipos, saneado, derivaciones) y es lo único que importa el test; `main.ts` hace efectos (proceso, HTTP, navegador) y solo escribe `ProbeRun` mediante las funciones de `report.ts`.

## Interfaces

### CLI (`effect/cli`, `17_scripts.md`)

```
vp run probe:realtime (--codex-home <dir> | --mock ok|denied) --out <file>
                      [--codex-bin <path>=codex] [--expect-version <v>=0.174.0]
```

- Exactamente uno de `--codex-home` o `--mock` (CA-1). `--out` obligatorio.
- `--codex-home`: se rechaza si `Path.resolve` da `<HOME>/.codex` (CA-1).
- `--out`: se rechaza si resuelve dentro de la raíz del repo, calculada como `Path.resolve(import.meta.dirname, "../../../../..")` (CA-1).
- `--mock`: el probe crea un `CODEX_HOME` temporal con `fs.makeTempDirectoryScoped` (se borra al salir, CA-4), imprime su ruta en la terminal (nunca en el reporte), levanta el mock y lanza Chromium headless.
- Salida: código 0 si escribió el reporte, aunque haya veredictos `fail`; distinto de 0 en errores de uso, guarda, versión o fallos inesperados (sin reporte). Errores como `Schema.TaggedError` (`ProbeUsageError`, `ProbeVersionMismatch`).

### Lanzamiento del app-server

```ts
ChildProcess.make(
  codexBin,
  [
    "app-server",
    "-c",
    "thread_unload_delay_secs=0",
    ...(mock
      ? [
          "-c",
          `experimental_realtime_webrtc_call_base_url="http://127.0.0.1:${mockPort}/v1"`,
          "-c",
          `experimental_realtime_ws_base_url="ws://127.0.0.1:${mockPort}/v1"`,
        ]
      : []),
  ],
  { cwd: workspaceDir, shell: false, env: { PATH, HOME, CODEX_HOME: codexHome } },
);
```

`PATH` y `HOME` se leen con `Config`; ninguna otra variable pasa al hijo (CA-3). `workspaceDir` es un directorio temporal scoped con dos archivos de muestra (`README.txt`, `notas.txt`).

### Secuencia del probe

1. `initialize {clientInfo:{name:"r4code-realtime-probe",…}, capabilities:{experimentalApi:true}}` + `initialized`. Extraer la versión del `userAgent`; si no contiene `--expect-version`, `ProbeVersionMismatch` (CA-2).
2. `account/read` → `{authMode: account?.type ?? "none", planType: account?.planType ?? null}`. Nada más del payload.
3. `thread/start {cwd: workspaceDir, sandbox:"read-only", approvalPolicy:"never"}`.
4. Live: `turn/start` con texto `Respondé solo: OK` y esperar `turn/completed` → `continuity.textTurnBefore`. Mock: `not-run`.
5. Intento websocket: `thread/realtime/start {threadId, outputModality:"audio"}` sin `transport`; esperar `started` | `error`+`closed` (20 s). Si arranca (cuenta con API key), `stop` inmediato.
6. Servir la página; en mock, abrirla con `playwright-core` (`chromium.launch({args:["--use-fake-device-for-media-stream","--use-fake-ui-for-media-stream"]})`, URL con `?auto=1`). En live, imprimir la URL.
7. `POST /offer` → contar líneas `^m=audio` (`offerAudioSections`) → `thread/realtime/start {threadId, outputModality:"audio", transport:{type:"webrtc", sdp}}` → esperar `realtime/sdp` (20 s) → responder `{sdp}`. La SDP nunca se guarda.
8. Durante la llamada: `item/started` con tipo de herramienta (`commandExecution`, `mcpToolCall`, `dynamicToolCall`, `fileChange`, `webSearch`, `collabAgentToolCall`) → `toolTurnDuringCall: "observed"` y el tipo a `toolItemTypes`. Cualquier server request de aprobación → respuesta de rechazo y `approvalRequestsDeclined += 1`. `transcript/*` y `outputAudio/delta` solo se ignoran. Si un decoder tipado (esquema 0.159) rechaza un payload 0.174, el tipo se lee del payload crudo con `handleUnknownServerNotification`.
9. `POST /hangup` (o mock: inmediatamente tras responder la oferta; o 30 min sin hangup) → `thread/realtime/stop` → esperar `closed` → `closedReason`, `sessionOutcome` (del ítem `realtimeSessionClosed`).
10. Live: `turn/start` de texto → `textTurnAfterHangup`; `thread/read {threadId, includeTurns:true}` → `threadItemTypes` (tipos distintos, sin contenido) y `transcriptItemsInThread` (algún tipo que contenga `realtime` o `transcript`, sin distinguir mayúsculas).
11. `toReport(run)` → validar con el `Schema` del reporte → escribir `--out` → responder `200 {done:true}` al hangup → imprimir resumen de veredictos y, en live, el recordatorio de Q3: `CODEX_HOME=<dir> <codex-bin> logout` y "no adjuntes ese directorio".

### HTTP del probe (`127.0.0.1`, puerto libre)

| Ruta           | Cuerpo                          | Respuesta                                                               |
| -------------- | ------------------------------- | ----------------------------------------------------------------------- |
| `GET /`        | —                               | `page.html`                                                             |
| `POST /offer`  | `{sdp: string}`                 | `200 {sdp}` · `502 {error}` (mensaje saneado) · `409` si ya hay llamada |
| `POST /events` | `{events: PageEvent[]}` (lotes) | `204`; se decodifica con `Schema`, lo inválido es `400`                 |
| `POST /hangup` | —                               | `200 {done:true}` cuando el reporte está escrito                        |

Servidor con `NodeHttpServer` + router de `effect/unstable/http` (patrón de `apps/server/src/server.ts`).

### Mock (`mock.ts`, solo modo `--mock`)

- `ok`: `POST /v1/realtime/calls` → `201`, `Location: /v1/realtime/calls/rtc_mock`, `content-type: application/sdp`, respuesta SDP fija. Upgrade WS en `/v1/realtime` → aceptar (`request.upgrade`, como `apps/server/src/ws.ts`) y mantener abierto hasta que el cliente cierre.
- `denied`: `POST /v1/realtime/calls` → `403`, header `cf-ray: 8f00test-EZE`, cuerpo `{"error":{"message":"Realtime voice is not available for this account. req_abc123 Bearer sk-live-test owner@example.com","code":"plan_required"}}`.

Si `request.upgrade` de Effect no permite aceptar el sideband sin protocolo propio, se usa `node:http` en ese archivo con `// @effect-diagnostics nodeBuiltinImport:off - <motivo>`.

### Página (`page.html`, JS inline, sin dependencias)

- `getUserMedia({audio:{echoCancellation:true}})`, un `RTCPeerConnection` con solo `addTrack(mic)` (una transceiver `sendrecv`, decisión 9 de `03`), espera fin de ICE gathering, `POST /offer`, `setRemoteDescription` (no en `?auto=1`), reproduce la pista remota en un `<audio>`.
- Detector de nivel con `AnalyserNode` sobre micrófono y pista remota; constantes `SPEECH_RMS = 0.02`, `SILENCE_RMS = 0.01`, `HANGOVER_MS = 300` (se mandan con los eventos y van al reporte). Muestreo y medidor visual a ≤ 10 Hz con `setInterval`; sin animaciones continuas.
- Guion: botón "Siguiente ronda" emite `round` en orden `ask`×5, `barge-in`×3, `tool-task`×1, con la instrucción visible de cada ronda. Los botones son marcadores y no dependen del estado de la conexión (si la oferta falló, la página muestra el error y "Colgar" sigue disponible); botón "Colgar" emite `round: hangup` y hace `POST /hangup`; al recibir `{done:true}` muestra "Reporte escrito".
- Eventos al probe en lotes cada 1 s y al colgar. Incluye `navigator.userAgent` una vez como `browser`.

## Datos

```ts
// report.ts
export const PageEvent = Schema.Union(
  Schema.Struct({ kind: Schema.Literals(["mic-speech-start", "mic-speech-end", "remote-audio-start", "remote-audio-silence"]), t: Schema.Number }),
  Schema.Struct({ kind: Schema.Literal("pc-state"), t: Schema.Number, state: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("round"), t: Schema.Number, round: Schema.Literals(["ask", "barge-in", "tool-task", "hangup"]) }),
  Schema.Struct({ kind: Schema.Literal("browser"), t: Schema.Number, userAgent: Schema.String }),
);

type Verdict = "pass" | "fail" | "blocked" | "not-run";
type Operation = "negotiate" | "speak" | "interrupt" | "tool-task" | "hangup" | "continue-text";
interface Summary { n: number; medianMs: number | null; p95Ms: number | null }

interface RealtimeProbeReport {
  schemaVersion: 1;
  mode: "mock" | "live";
  mockScenario: "ok" | "denied" | null;
  startedAt: string;                       // ISO 8601
  environment: { codexVersion: string; userAgent: string; os: string /* `${platform} ${release} ${arch}` */; browser: string | null };
  account: { authMode: "chatgpt" | "apiKey" | "none"; planType: string | null };
  attempts: ReadonlyArray<{
    transport: "websocket" | "webrtc";
    offerAudioSections: number | null;      // solo webrtc
    outcome: "started" | "realtime-error" | "rpc-error" | "timeout";
    negotiatedVersion: "v1" | "v2" | "v3" | null;
    message: string | null;                 // sanitizeMessage
    startToStartedMs: number | null;
    startToSdpMs: number | null;
    closedReason: string | null;
    sessionOutcome: "ended" | "failed" | null;
  }>;
  measurements: {
    endOfSpeechToFirstAudioMs: ReadonlyArray<number>;
    bargeInToSilenceMs: ReadonlyArray<number>;
    endOfSpeechSummary: Summary;
    bargeInSummary: Summary;
    thresholds: { speechRms: number; silenceRms: number; hangoverMs: number };
  };
  continuity: {
    textTurnBefore: Verdict;
    toolTurnDuringCall: "observed" | "not-observed" | "not-run";
    toolItemTypes: ReadonlyArray<string>;
    approvalRequestsDeclined: number;
    textTurnAfterHangup: Verdict;
    threadItemTypes: ReadonlyArray<string>;
    transcriptItemsInThread: boolean | null;
  };
  verdicts: Record<Operation, Verdict>;
}

export const sanitizeMessage: (raw: string) => string;
export const countAudioSections: (sdp: string) => number;
export const deriveMeasurements: (events: ReadonlyArray<PageEvent>) => RealtimeProbeReport["measurements"];
export const deriveVerdicts: (run: ProbeRun) => Record<Operation, Verdict>;
export const toReport: (run: ProbeRun) => RealtimeProbeReport;
```

`ProbeRun` es el acumulador mutable de `main.ts` (un `Ref`): entorno, cuenta, intentos, eventos de página, rondas y continuidad. Nunca contiene SDP, audio ni texto de transcripción; esos valores pasan por el probe sin asignarse a `ProbeRun`.

**`sanitizeMessage`:** reemplaza por `<redacted>`: `Bearer\s+\S+`, `sk-[\w-]+`, `eyJ[\w.-]+`, `(req|call|rtc|sess|thread|resp)_[A-Za-z0-9]+`, UUIDs, emails, `cf-ray[:=]?\s*\S+`, rutas `/(Users|home)/\S+`; recorta a 300 caracteres.

**`deriveMeasurements`:** reglas de CA-7; p95 por rango más cercano (`sorted[ceil(0.95·n) − 1]`).

**`deriveVerdicts`:**

| Operación     | `pass`                                        | `fail`                                                | `blocked`        | `not-run`             |
| ------------- | --------------------------------------------- | ----------------------------------------------------- | ---------------- | --------------------- |
| negotiate     | intento webrtc `started` y con `startToSdpMs` | intento webrtc `realtime-error`/`rpc-error`/`timeout` | —                | no hubo oferta        |
| speak         | rondas `ask` > 0 y muestras ≥ rondas `ask`    | rondas `ask` > 0 y menos muestras                     | negotiate ≠ pass | sin rondas `ask`      |
| interrupt     | ídem con `barge-in`                           | ídem                                                  | negotiate ≠ pass | sin rondas `barge-in` |
| tool-task     | `observed`                                    | ronda `tool-task` y `not-observed`                    | negotiate ≠ pass | sin ronda `tool-task` |
| hangup        | `closedReason: "requested"` tras stop         | otro `closedReason` o sin `closed`                    | negotiate ≠ pass | —                     |
| continue-text | `textTurnAfterHangup: pass`                   | `textTurnAfterHangup: fail`                           | —                | modo mock             |

**Migraciones:** ninguna. El probe no lee ni escribe estado de T3 (ni `~/.t3`, ni SQLite, ni settings). El reporte es un archivo suelto con `schemaVersion: 1`; un rollback borra código sin dejar datos.

## Seguridad

- **Cuenta:** la personal del dueño, autorizada el 2026-12-06 solo para este ensayo (Q1); siempre en un `CODEX_HOME` dedicado, nunca `~/.codex` (guarda en CLI).
- **Máquinas:** ninguna corrida autenticada en OVH (Q2). Los agentes solo usan `--mock`, que crea un `CODEX_HOME` temporal vacío; el entorno mínimo impide heredar `OPENAI_API_KEY` (CA-3).
- **Reporte:** allowlist por construcción (`toReport` solo copia campos tipados, nunca hace spread de payloads). Sin SDP (IPs locales, ufrag/pwd, fingerprint), audio, transcripciones, email, workspace, ids ni rutas. Mensajes saneados (CA-6). `--out` fuera del repo.
- **Red:** el probe y el mock escuchan solo en `127.0.0.1`. La página no tiene CORS abierto ni rutas que ejecuten nada fuera del guion.
- **Thread:** `sandbox: read-only`, `approvalPolicy: never`, directorio temporal con dos archivos; las aprobaciones se rechazan.
- **Limpieza (Q3):** tras la corrida live, `codex logout`; el `CODEX_HOME` de ensayo queda solo en la Mac del dueño, no se adjunta ni se commitea.

## Archivos

| Archivo                                                                        | Cambio                                                                                                                                                                                |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/effect-codex-app-server/test/examples/realtime-probe/report.ts`      | nuevo, puro                                                                                                                                                                           |
| `packages/effect-codex-app-server/test/examples/realtime-probe/report.test.ts` | nuevo, `@effect/vitest`                                                                                                                                                               |
| `packages/effect-codex-app-server/test/examples/realtime-probe/main.ts`        | nuevo, CLI y orquestación                                                                                                                                                             |
| `packages/effect-codex-app-server/test/examples/realtime-probe/mock.ts`        | nuevo, mock `ok`/`denied`                                                                                                                                                             |
| `packages/effect-codex-app-server/test/examples/realtime-probe/page.html`      | nuevo                                                                                                                                                                                 |
| `packages/effect-codex-app-server/package.json`                                | script `"probe:realtime": "node test/examples/realtime-probe/main.ts"`; devDependency `"playwright-core": "1.64.1"` (misma versión que `apps/server` y `scripts`, sin descarga nueva) |
| `pnpm-lock.yaml`                                                               | solo el importer del paquete                                                                                                                                                          |
| `docs/r4code/v1-codex-realtime.md`                                             | nuevo, decisión de capacidad                                                                                                                                                          |
| `docs/r4code/plan.md`                                                          | enlace en la fila V1                                                                                                                                                                  |

Nada en `apps/server`, `packages/contracts`, `packages/client-runtime`, web, desktop ni mobile: ningún CA lo exige. `playwright-core` se descartó como alternativa a una oferta SDP fija porque sin navegador la página (la parte que el dueño usa) no se prueba antes de su corrida; el costo es una devDependency ya presente en el monorepo.

## Tests: qué se commitea

- **Se commitea** `report.test.ts` (una sola `describe` por función, tablas con `it.each`): `sanitizeMessage` guarda secretos (keep bar: security/secrets); `deriveMeasurements` es la única evidencia de latencia y V2 repite el probe para comparar p95. Puro, milisegundos, sin reloj real (los `t` son datos).
- **No se commitea** nada para `main.ts`, `mock.ts` ni `page.html`: tooling de desarrollo, fuera del keep bar (`15_testing.md`). Su prueba son las corridas `--mock ok` y `--mock denied`, con salida adjunta a la PR.

## Verificación (perfil)

Desde la raíz del worktree:

```sh
pnpm exec vp run check:changed
pnpm exec vp test run packages/effect-codex-app-server/test/examples/realtime-probe/report.test.ts
(cd packages/effect-codex-app-server && pnpm exec vp run typecheck)
```

- **Build del paquete:** no aplica como paso aparte. `effect-codex-app-server` es privado y exporta sus fuentes TS (`package.json#exports` apunta a `src/*.ts`), sin script `build`; su "build" es el typecheck. `check:changed` además typechequea dependientes (`apps/server`).
- **E2E por la entrada desplegable con `T3CODE_DEV_SEED=0`:** no aplica. El cambio no tiene superficie de producto: no toca servidor, contracts, web, desktop ni mobile, no lee ni escribe estado de T3 y no cambia el bundle. El E2E de este cambio es el propio probe contra el app-server real 0.174.0 y el mock, ejecutable por un comando del paquete:

```sh
SP=<directorio absoluto fuera del repo, p. ej. el scratchpad de la sesión del agente>
mkdir -p "$SP" && cd packages/effect-codex-app-server
OPENAI_API_KEY=sk-fake pnpm exec vp run probe:realtime --mock ok --codex-bin /home/agents/.local/bin/codex --out "$SP/mock-ok.json"
pnpm exec vp run probe:realtime --mock denied --codex-bin /home/agents/.local/bin/codex --out "$SP/mock-denied.json"
jq -e '.verdicts.negotiate=="pass" and .verdicts.hangup=="pass" and (.attempts[]|select(.transport=="webrtc")|.offerAudioSections==1 and .negotiatedVersion=="v1" and .closedReason=="requested") and (.attempts[]|select(.transport=="websocket")|.message|test("requires API key auth"))' "$SP/mock-ok.json"
jq -e '.verdicts.negotiate=="fail" and .verdicts.speak=="blocked" and .verdicts.hangup=="blocked" and (.attempts[]|select(.transport=="webrtc")|.outcome=="realtime-error" and .closedReason=="error")' "$SP/mock-denied.json"
! rg -n 'v=0|a=fingerprint|a=ice-ufrag|a=candidate|sk-|Bearer|eyJ|req_abc123|@|/home/|/Users/|8f00test' "$SP"/mock-*.json
```

Guardas (CA-1, CA-2), cada una con código ≠ 0 y sin archivo:

```sh
pnpm exec vp run probe:realtime --mock ok                                   # falta --out
pnpm exec vp run probe:realtime --mock ok --codex-home /tmp/x --out "$SP/a.json"
pnpm exec vp run probe:realtime --codex-home ~/.codex --out "$SP/b.json"
pnpm exec vp run probe:realtime --mock ok --out ./report.json               # dentro del repo
pnpm exec vp run probe:realtime --mock ok --expect-version 9.9.9 --codex-bin /home/agents/.local/bin/codex --out "$SP/c.json"
```

Ningún agente corre el modo live ni apunta `--codex-home` a un directorio con credenciales (Q2).

## Procedimiento del dueño

En su Mac, con Chrome, parlantes (no auriculares) y un checkout de la rama de la PR con `pnpm install` hecho.

```sh
# 1. Codex fijado en un prefijo aislado
mkdir -p ~/r4code-v1/codex-home
npm install --prefix ~/r4code-v1/codex @openai/codex@0.174.0
~/r4code-v1/codex/node_modules/.bin/codex --version          # codex-cli 0.174.0

# 2. Login de la cuenta personal en el CODEX_HOME de ensayo (nunca ~/.codex)
CODEX_HOME=~/r4code-v1/codex-home ~/r4code-v1/codex/node_modules/.bin/codex login

# 3. Probe
cd <checkout>/packages/effect-codex-app-server
pnpm exec vp run probe:realtime --codex-home ~/r4code-v1/codex-home \
  --codex-bin ~/r4code-v1/codex/node_modules/.bin/codex --out ~/r4code-v1/report.json
```

4. Abrir en Chrome la URL `http://127.0.0.1:<puerto>/` que imprime el probe y permitir el micrófono.
5. Rondas con "Siguiente ronda": 5 `ask` (pregunta corta, esperar la respuesta completa), 3 `barge-in` (pedir algo largo, p. ej. "contame en detalle la historia de Unix", y hablar encima apenas empiece), 1 `tool-task` ("listá los archivos de esta carpeta", esperar la respuesta). Luego "Colgar".
6. Esperar "Reporte escrito" en la página y el resumen en la terminal. Si la negociación falla, igual seguir con 7–9: es un resultado válido (CA-9).
7. Revisar el reporte; este comando no debe imprimir nada:
   `grep -nE 'v=0|a=fingerprint|a=candidate|sk-|Bearer|eyJ|@|/Users/' ~/r4code-v1/report.json`
8. Publicar en la issue #2:
   `{ printf '```json\n'; cat ~/r4code-v1/report.json; printf '\n```\n'; } | gh issue comment 2 --repo ram4-dev/r4code --body-file -`
9. Limpieza (Q3): `CODEX_HOME=~/r4code-v1/codex-home ~/r4code-v1/codex/node_modules/.bin/codex logout`. Conservar `~/r4code-v1/codex-home` en la Mac; no adjuntarlo ni commitearlo.

## Decisión de capacidad (`docs/r4code/v1-codex-realtime.md`)

Página corta en español. Secciones: Entorno (OVH: Linux, codex 0.174.0, Chromium 1248 headless; Mac del dueño: pendiente, `environment` del reporte), Autorización (cuenta personal del dueño, 2026-12-06, solo este ensayo, `CODEX_HOME` aislado, logout al terminar), Matriz, Veredicto por operación, Qué bloquea V2, Reglas de protocolo para V2, Cómo repetir (`vp run probe:realtime`, enlace al procedimiento).

### Matriz inicial

| #   | Capacidad                                                                    | Transporte | Cuenta   | Estado                                | Evidencia o campo que lo llena                             |
| --- | ---------------------------------------------------------------------------- | ---------- | -------- | ------------------------------------- | ---------------------------------------------------------- |
| 1   | `initialize` sin `experimentalApi` rechaza `thread/realtime/*` (`-32600`)    | —          | ninguna  | probado                               | prototipo (03, decisión 1)                                 |
| 2   | `start` responde `{}` siempre; el resultado llega por notificación           | ambos      | ninguna  | probado                               | 03, decisión 2                                             |
| 3   | Thread inexistente: `-32600 thread not found` síncrono                       | —          | ninguna  | probado                               | 03, decisión 2                                             |
| 4   | Websocket sin API key: `requires API key auth`, sin tocar red                | websocket  | ninguna  | probado, `blocked`                    | 03, decisión 3; `--mock ok` (CA-3)                         |
| 5   | Websocket con la cuenta del dueño                                            | websocket  | personal | pendiente del dueño                   | `attempts[websocket].outcome/message`                      |
| 6   | `POST /realtime/calls` sin auth: `401` de `api.openai.com`                   | webrtc     | ninguna  | probado                               | 03, decisión 4                                             |
| 7   | `POST /realtime/calls` (SDP) con la cuenta del dueño                         | webrtc     | personal | pendiente del dueño                   | `attempts[webrtc].outcome/startToSdpMs/message`, `account` |
| 8   | Sideband contra mock: `stop` → `ended`/`requested`; caída → `failed`/`error` | webrtc     | ninguna  | probado                               | 03, decisión 5; `--mock ok`                                |
| 9   | Sideband real                                                                | webrtc     | personal | pendiente del dueño                   | `attempts[webrtc].sessionOutcome/closedReason`             |
| 10  | Versión: `v2` rechazada en webrtc, default `v1`                              | webrtc     | ninguna  | probado                               | 03, decisión 6; `negotiatedVersion`                        |
| 11  | Oferta de Chromium: una `m=audio`, opus/48000                                | webrtc     | ninguna  | probado headless                      | 03, decisiones 8–9; `offerAudioSections`                   |
| 12  | Media bidireccional real                                                     | webrtc     | personal | pendiente del dueño                   | `verdicts.speak`                                           |
| 13  | Fin de habla → primer audio                                                  | webrtc     | personal | pendiente del dueño                   | `measurements.endOfSpeechSummary`                          |
| 14  | Interrupción → silencio                                                      | webrtc     | personal | pendiente del dueño                   | `measurements.bargeInSummary`                              |
| 15  | Tarea con herramienta durante la llamada                                     | webrtc     | personal | pendiente del dueño                   | `continuity.toolTurnDuringCall/toolItemTypes`              |
| 16  | Colgar                                                                       | webrtc     | personal | mock `pass`; real pendiente del dueño | `verdicts.hangup`                                          |
| 17  | Seguir escribiendo en el mismo thread                                        | —          | personal | pendiente del dueño                   | `continuity.textTurnAfterHangup`                           |
| 18  | Ítems de transcripción persistidos en el thread                              | —          | personal | pendiente del dueño                   | `continuity.transcriptItemsInThread/threadItemTypes`       |
| 19  | Plan de la cuenta que habilita la voz                                        | —          | personal | pendiente del dueño                   | `account.planType` + `verdicts.negotiate`                  |

### Qué bloquea V2

| Si falla                                            | Bloquea                                                | Salida                                                                                              |
| --------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `negotiate` por acceso (403/401, plan)              | V2 completo para cuentas ChatGPT; V3 hereda el bloqueo | decisión del dueño: corrida con API key (otro costo) o esperar otra versión de Codex; V2 no arranca |
| `negotiate` con acceso aceptado (sideband, timeout) | V2 completo                                            | reportar upstream y repetir con la siguiente versión fijada                                         |
| `speak`                                             | V2 completo                                            | —                                                                                                   |
| `interrupt`                                         | el criterio "interrumpir" de V2                        | V2 sin barge-in solo con decisión de producto del dueño                                             |
| `tool-task`                                         | "llamar mientras corre el trabajo" (V2/V3)             | V2 solo voz, con decisión de producto del dueño                                                     |
| `hangup`                                            | V2 completo (puerta de un solo sentido)                | —                                                                                                   |
| `continue-text`                                     | V2 completo (el thread tiene que seguir)               | —                                                                                                   |
| latencias altas                                     | no bloquean                                            | fijan el presupuesto inicial de V2                                                                  |
| `transcriptItemsInThread: true`                     | mostrar o persistir transcripciones en V2              | política de transcripción antes de V2 (plan, requisitos V2)                                         |

### Reglas de protocolo para V2

`experimentalApi: true` en `initialize`; no confiar en la respuesta de `start`, esperar `started`/`sdp` o `error`/`closed`; websocket exige API key; webrtc negocia `v1` por defecto y rechaza `v2`; una sola transceiver `sendrecv`; `outputAudio/delta` y `transcript/*` fuera del log durable; el `CODEX_HOME` de un ensayo nunca es el del usuario.

## Trazabilidad CA → verificación → tarea

| CA    | Tipo     | Verificación                                                                                                                                                                                | Tarea                      |
| ----- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| CA-1  | headless | comandos de guardas (§ Verificación)                                                                                                                                                        | T2                         |
| CA-2  | headless | `--expect-version 9.9.9` falla; `--mock ok` registra `0.174.0`                                                                                                                              | T2                         |
| CA-3  | headless | `OPENAI_API_KEY=sk-fake … --mock ok` + `jq` sobre el intento websocket                                                                                                                      | T2                         |
| CA-4  | headless | `--mock ok` + `jq` (§ Verificación); `test ! -e <ruta de CODEX_HOME impresa>`                                                                                                               | T2                         |
| CA-5  | headless | `--mock denied` + `jq` + `rg`                                                                                                                                                               | T3                         |
| CA-6  | headless | `report.test.ts` (`sanitizeMessage`) + `rg` sobre los dos reportes mock                                                                                                                     | T1, T3                     |
| CA-7  | headless | `report.test.ts` (`deriveMeasurements`)                                                                                                                                                     | T1                         |
| CA-8  | headless | revisión del doc: `rg -n 'pendiente del dueño' docs/r4code/v1-codex-realtime.md` lista las filas 5, 7, 9, 12–19; `rg -n 'v1-codex-realtime' docs/r4code/plan.md`; `check:changed` (formato) | T5                         |
| CA-9  | dueño    | procedimiento pasos 1–6; `environment`, `account`, `attempts[]`, `verdicts.negotiate`                                                                                                       | T4 (código), T6 (registro) |
| CA-10 | dueño    | paso 5 (`ask`×5); `endOfSpeechSummary`, `verdicts.speak`                                                                                                                                    | T4, T6                     |
| CA-11 | dueño    | paso 5 (`barge-in`×3); `bargeInSummary`, `verdicts.interrupt`                                                                                                                               | T4, T6                     |
| CA-12 | dueño    | paso 5 (`tool-task`); `continuity.toolTurnDuringCall`, `verdicts["tool-task"]`                                                                                                              | T4, T6                     |
| CA-13 | dueño    | paso 5 ("Colgar"); `closedReason`, `textTurnAfterHangup`, `verdicts.hangup`, `verdicts["continue-text"]`                                                                                    | T4, T6                     |
| CA-14 | dueño    | pasos 7–9; comentario en la issue #2                                                                                                                                                        | T6                         |

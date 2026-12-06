---
task: issue-2-codex-realtime-probe
type: design-discussion
repo: ram4-dev/r4code
branch: agent/issue-2-v1-probar-una-llamada-realtime-de-codex-7gzf
sha: caeebbbaa3120bdac90092b7c17ce8aa81591c0c
---

# Design discussion · V1 Codex realtime sobre un thread existente

## Summary of change request

V1 es un ensayo de viabilidad. No es una feature de producto, que corresponde a V2. Hay que probar si el app-server de Codex, con versión fijada y la cuenta personal del dueño autorizada para este ensayo, puede sostener una llamada de voz sobre un thread que ya tiene historia. La llamada tiene que permitir hablar, interrumpir, pedir una tarea con herramienta, colgar y seguir escribiendo en el mismo thread. Se miden dos tiempos, fin de habla a primer audio e interrupción a silencio, y el resultado se registra sin guardar audio, transcripciones ni credenciales. La entrega termina en una decisión escrita de capacidad: matriz, entorno, veredicto por operación y qué bloquea V2 si algo falla.

## Current State

- Un usuario de T3/R4Code puede dictar texto (voz a texto) en web, desktop y mobile. No puede hablar con un proveedor ni escucharlo.
- Los threads de Codex son solo de texto. Si Codex emite eventos de llamada, el servidor los descarta en silencio.
- No hay forma de probar una llamada realtime de Codex desde el repo. El único probe manual del paquete de Codex inicializa el app-server y lista cuenta y skills.
- Nadie sabe si la cuenta ChatGPT, que es la forma habitual de entrar a Codex en T3, alcanza para una llamada, ni cuánto tarda una respuesta hablada.

## Desired End State

1. **Lo que corre un agente sin humano (headless):** un comando del paquete de Codex arranca el app-server fijado con un `CODEX_HOME` aislado y vacío, y apunta las URLs de llamada a un mock local. Recorre el plano de control (gate experimental, `start` → `started` + `sdp`, `stop` → `closed`, error sin auth, thread inexistente) y escribe el mismo reporte JSON que la corrida real, con `mode: "mock"`. Opcionalmente usa Chromium headless con micrófono falso para generar una oferta WebRTC real y retransmitirla. Esto es prueba para la PR, no un test que se commitea.
2. **Lo que corre el dueño en su Mac (micrófono y parlantes reales):** un procedimiento repetible, de unos 15 minutos y siempre con el mismo guion:
   1. Instalar `codex` 0.174.0 en un prefijo aislado.
   2. Hacer `codex login` con su cuenta personal (autorizada para este ensayo, Q1) en un `CODEX_HOME` dedicado, nunca `~/.codex`.
   3. Correr `vp run probe:realtime -- --codex-home <dir> --codex-bin <bin> --out <archivo>`.
   4. Abrir en Chrome la URL `127.0.0.1` que imprime el probe.
   5. Seguir las rondas guiadas: 5 preguntas habladas, 3 interrupciones y 1 tarea con herramienta.
   6. Colgar. El probe envía entonces un turno de texto en el mismo thread.
   7. Revisar el reporte y adjuntarlo a la issue.
   8. Hacer `codex logout` en ese `CODEX_HOME` y conservar el directorio en la Mac sin adjuntarlo (Q3).
3. **Reporte:** JSON con versión y userAgent de Codex, SO, navegador, modo de auth y `planType` (nunca email, workspace, ids de cuenta ni tokens). Por cada intento registra transporte pedido, versión negociada, resultado, mensaje de error saneado y tiempos de control. También incluye las muestras de los dos tiempos (n, mediana, p95), la continuidad (turno de texto previo, turno de herramienta observado durante la llamada, turno de texto tras colgar, si aparecen ítems de transcripción en el thread) y un veredicto por operación (`pass` / `fail` / `blocked` / `not-run`). No guarda SDP, audio ni texto de transcripción.
4. **Decisión escrita:** `docs/r4code/v1-codex-realtime.md`, breve, con entorno, matriz, veredictos, bloqueos para V2 y reglas duraderas del protocolo (por ejemplo, que websocket exige API key), enlazada desde la fila V1 de `docs/r4code/plan.md`. El reporte del dueño va como comentario en la issue #2.

## What we're not doing

- No tocamos `apps/server` (adaptador, orchestration-v2), `packages/contracts`, `packages/client-runtime` ni ninguna UI. Conectar el thread al adaptador y los controles de llamada son V2.
- No regeneramos `packages/effect-codex-app-server` ni subimos su `UPSTREAM_REF`, que hoy apunta a 0.159.
- No probamos mobile, relay/tunnel, corte de red, permiso de micrófono denegado, eco ni tareas largas. Esos casos son de V2 según el plan.
- No probamos el transporte websocket con audio PCM por JSON-RPC: Q1 no incluye API key. El probe hace un solo intento websocket sin audio para registrar la autorización que exige con la cuenta del dueño.
- No commiteamos tests: el probe es tooling de desarrollo y queda fuera del keep bar de `15_testing.md`.
- No hacemos `thread/resume` tras reiniciar el app-server. "Thread existente" significa un thread con un turno previo en la misma sesión del app-server.
- No traducimos la página del probe: es una herramienta de mantenedor, no copy de producto.

## Proposed End State Architecture

### Forma de los datos

Hay un solo estado: la **corrida del probe** (`ProbeRun`). Cruza dos límites: probe ↔ app-server (JSON-RPC por stdio) y probe ↔ página del navegador (HTTP local).

**Forma A: la página es dueña de la llamada.** La página hace `getUserMedia` + `RTCPeerConnection`, calcula sus métricas y arma el reporte. El probe es un proxy HTTP→JSON-RPC que reenvía la oferta y devuelve la respuesta. Los eventos del app-server (`error`, `closed`, turnos, ítems) quedan en el probe y las métricas en la página. Eso da dos dueños y obliga a fusionar al final. Además, la página tendría que conocer el protocolo de Codex.

**Forma B (elegida): el probe es dueño de la corrida y la página es tonta.** La página expone solo lo que la Mac posee (micrófono, parlantes, WebRTC) y emite eventos crudos con su reloj monótono. El probe guarda intentos, eventos y continuidad, deriva los tiempos y escribe el reporte. La página no sabe nada de Codex y el app-server no sabe nada de la página.

```ts
// Página → probe (POST /events). Reloj de la página: performance.now().
type PageEvent =
  | { kind: "mic-speech-start" | "mic-speech-end"; t: number }
  | { kind: "remote-audio-start" | "remote-audio-silence"; t: number }
  | { kind: "pc-state"; t: number; state: RTCPeerConnectionState }
  | { kind: "round"; t: number; round: "ask" | "barge-in" | "tool-task" | "hangup" };

// Probe ↔ página: negociación (una sola transceiver sendrecv de audio).
// POST /offer {sdp} → 200 {sdp: answer} | 502 {error}
// POST /hangup → 204  (el probe hace thread/realtime/stop)

type Verdict = "pass" | "fail" | "blocked" | "not-run";
type Operation = "negotiate" | "speak" | "interrupt" | "tool-task" | "hangup" | "continue-text";

interface RealtimeProbeReport {
  readonly schemaVersion: 1;
  readonly mode: "mock" | "live";
  readonly environment: {
    codexVersion: string;
    userAgent: string;
    os: string;
    browser: string | null;
  };
  readonly account: { authMode: "chatgpt" | "apiKey" | "none"; planType: string | null };
  readonly attempts: ReadonlyArray<{
    transport: "webrtc" | "websocket";
    negotiatedVersion: "v1" | "v2" | "v3" | null;
    outcome: "started" | "realtime-error" | "rpc-error";
    message: string | null; // saneado: sin tokens, cf-ray ni ids
    startToStartedMs: number | null;
    startToSdpMs: number | null;
    closedReason: string | null; // "requested" | "error" | …
  }>;
  readonly measurements: {
    endOfSpeechToFirstAudioMs: ReadonlyArray<number>;
    bargeInToSilenceMs: ReadonlyArray<number>;
    thresholds: { speechRms: number; silenceRms: number; hangoverMs: number };
  };
  readonly continuity: {
    textTurnBefore: Verdict;
    toolTurnDuringCall: "observed" | "not-observed"; // solo tipos de turn/item, sin texto
    textTurnAfterHangup: Verdict;
    transcriptItemsInThread: boolean | null;
  };
  readonly verdicts: Record<Operation, Verdict>;
}
```

**Tipado de los requests realtime.** Hay dos formas posibles:

1. Agregar `thread/realtime/{start,stop,listVoices}` a `ManualClientRequests` del generador para que el paquete las exponga tipadas.
2. Esquemas `Schema` locales en el probe más `client.raw.request`. Las 11 notificaciones ya están tipadas en el paquete, así que solo faltan los requests.

Elegimos la 2 para V1. La 1 obliga a escribir a mano esquemas JSON de la forma 0.174 en un generador fijado en 0.159 y que descarga de GitHub, y cambia la superficie de un paquete que usa el servidor. El único llamador de V1 es el probe. V2, cuando el adaptador consuma realtime, pasa a ser el dueño del tipado y del bump de `UPSTREAM_REF`.

### Cuenta, máquinas y limpieza (Q1–Q3)

| Quién  | Dónde  | Modo                                                                  | Credenciales                                                                    | Evidencia                                            |
| ------ | ------ | --------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Agente | OVH    | `--mock ok` / `--mock denied` + Chromium headless con micrófono falso | ninguna: `CODEX_HOME` temporal vacío, entorno mínimo                            | reporte `mode:"mock"` en la PR                       |
| Dueño  | su Mac | live, Chrome con micrófono y parlantes reales                         | su cuenta personal (autorizada 2026-12-06) logueada en un `CODEX_HOME` dedicado | reporte `mode:"live"` como comentario en la issue #2 |

Al terminar la corrida live: `codex logout` en el `CODEX_HOME` de ensayo; el directorio se conserva en la Mac, no se adjunta ni se commitea. El reporte no lleva rutas, email, workspace, ids ni tokens.

### Flujo

```mermaid
sequenceDiagram
  participant P as Página (Chrome, 127.0.0.1)
  participant R as Probe (CLI, dueño de ProbeRun)
  participant A as codex app-server 0.174.0 (stdio)
  participant O as OpenAI /realtime/calls (o mock local)
  R->>A: initialize{experimentalApi:true}, account/read (solo type+planType)
  R->>A: thread/start{cwd: tmp, sandbox read-only, approval never} + turn/start (texto)
  P->>R: POST /offer {sdp}
  R->>A: thread/realtime/start{threadId, outputModality:"audio", transport:{webrtc, sdp}}
  A-->>R: {} (siempre)
  A->>O: POST multipart(sdp, session) + WS sideband ?call_id=
  A-->>R: realtime/started{version} + realtime/sdp{answer}  |  realtime/error + closed
  R-->>P: 200 {sdp: answer}
  P<<->>O: media WebRTC directa
  P->>R: PageEvent* (mic/remote/rondas)
  A-->>R: turn/*, item/* (tipos), transcript/* (solo conteos)
  P->>R: POST /hangup
  R->>A: thread/realtime/stop → closed{reason:"requested"}
  R->>A: turn/start (texto) + thread/read → continuidad
  R->>R: deriva tiempos, veredictos, escribe reporte
```

### Archivos

Fijados en [05-spec-tecnica.md](05-spec-tecnica.md); el tipo `RealtimeProbeReport` final (con `offerAudioSections`, `approvalRequestsDeclined`, resúmenes y sin rutas) también está ahí. Lista original:

- `packages/effect-codex-app-server/test/examples/codex-realtime-probe.ts` (CLI con `effect/cli`, servidor HTTP local, mock opcional) y `codex-realtime-probe.html` (página estática).
- `packages/effect-codex-app-server/package.json`: script `probe:realtime`.
- `docs/r4code/v1-codex-realtime.md` (decisión escrita) y un enlace en la fila V1 de `docs/r4code/plan.md`.

## Decisiones tomadas

Prototipos descartables en `/tmp/claude-1001/-home-agents--t3-worktrees-r4code-agent-issue-2-v1-probar-979fb3d741e7a752/55268017-8174-44c2-933b-28a2ea9f4a2d/scratchpad/proto/` (`drive.mjs`, `drive2.mjs`, `drive3.mjs`, `mock.mjs`, `offer.mjs`). Todos usaron `/home/agents/.local/bin/codex` 0.174.0 con un `CODEX_HOME` nuevo y vacío, `HOME` en el scratchpad, sin `OPENAI_API_KEY` y sin tocar `~/.codex`.

1. **Gate experimental.** Si `initialize` no envía `experimentalApi: true`, `thread/realtime/start`, `stop` y `listVoices` responden `-32600 "… requires experimentalApi capability"` (probado). El probe siempre lo envía. El servidor ya lo hace, así que V2 no cambia el handshake.
2. **`start` responde `{}` aunque falle.** El resultado llega después por notificación: `thread/realtime/started` + `thread/realtime/sdp`, o `thread/realtime/error` + `thread/realtime/closed` (probado). El probe espera esas notificaciones con timeout y nunca da por buena la respuesta. Solo un thread inexistente da error RPC síncrono: `-32600 "thread not found: <id>"` (probado).
3. **Websocket exige API key en 0.174.0.** Sin auth, con y sin `transport` explícito, el resultado es `realtime/error "realtime conversation requires API key auth"` antes de tocar la red (probado; coincide con `realtime_conversation.rs#L2493-L2516`). Con una cuenta ChatGPT, websocket no es viable. El camino de V1 es webrtc, y websocket aparece en la matriz como `blocked` por auth (Q1 no incluye API key).
4. **Forma de la negociación webrtc.** El app-server hace `POST <base>/realtime/calls?intent=quicksilver&architecture=avas` multipart con `sdp` y `session`: modelo `gpt-realtime-1.5`, `audio/pcm` 24 kHz, voz `cove` y unos 7 KB de instrucciones de identidad de Codex. Los headers incluyen `thread-id`, `session-id` y `originator`. Toma el call id del header `Location` y abre un **websocket sideband** a `<ws_base>/realtime?intent=quicksilver&call_id=<id>` (probado con mock). Sin auth, la llamada sale a `https://api.openai.com/v1/realtime/calls` y recibe `401 "You didn't provide an API key"` (probado). Si con auth ChatGPT el destino es otro (`/backend-api`) y si lo aceptan, solo lo resuelve la corrida autenticada del dueño (Q1, Q2). La matriz registra por separado `calls` (SDP) y `sideband`.
5. **Fallo del sideband.** Cuando el sideband no conecta, llegan `realtime/error`, `item realtimeSessionClosed{outcome:"failed"}` y `closed{reason:"error"}`. Un `stop` normal da `outcome:"ended"` y `closed{reason:"requested"}` (probado). El probe mapea `closed.reason` y `outcome` al veredicto de `hangup` y `negotiate`.
6. **Versión de sesión.** Con webrtc, `version:"v2"` se rechaza con `"AVAS realtime calls require realtime v1 or v3"`, y el default negocia `v1` (probado). El probe usa el default y registra la `version` de `started`. No se agrega un flag de versión (YAGNI).
7. **Verificación headless.** Usa las claves de config `experimental_realtime_webrtc_call_base_url` y `experimental_realtime_ws_base_url` apuntadas a un mock local en `127.0.0.1`. Es el mismo patrón que los tests upstream (`app-server/tests/suite/v2/realtime_conversation.rs`). El modo `--mock` del probe lo hace solo y lo usa el agente como prueba en la PR.
8. **Oferta real en headless.** Chromium de Playwright (ya está en el repo, 1.64.1) con `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream` genera una oferta con opus/48000 y 4 candidatos, y el app-server la reenvía intacta al mock (probado). Esa respuesta del mock no establece media, así que `setRemoteDescription` y el audio quedan para la corrida del dueño.
9. **Una sola transceiver `sendrecv`.** Usar `addTrack(mic)` más `addTransceiver("audio", recvonly)` produjo dos `m=audio` (probado). La página usa solo `addTrack(mic)` (sendrecv) y reproduce la pista remota.
10. **Dónde vive el probe.** Va en `packages/effect-codex-app-server/test/examples/`, junto al probe existente (`vp run probe`), con el script `probe:realtime`. Sigue `17_scripts.md`: Effect, `effect/cli`, `import.meta.main` y servicios de plataforma. Así V2 lo puede repetir para comparar p95, como pide el plan. No toca `apps/server` porque conectar el adaptador es V2.
11. **Versión fijada.** El probe lee la versión del `userAgent` de `initialize` y aborta si no es `0.174.0`, salvo `--expect-version <v>`. Arranca el app-server con `-c thread_unload_delay_secs=0`, igual que `codexAppServerArgs` del servidor, para que el resultado valga para el camino de V2.
12. **Credenciales explícitas.** `--codex-home` es obligatorio y no tiene default. El probe pasa al hijo un entorno mínimo (`PATH`, `HOME`, `CODEX_HOME`) para que no herede `OPENAI_API_KEY` por accidente. Si `--codex-home` resuelve a `~/.codex`, aborta siempre: la cuenta personal está autorizada (Q1), pero el ensayo vive en un `CODEX_HOME` aislado. Motivo: el perfil prohíbe consumir cuentas personales sin autorización y Q1 la acota a este ensayo y a un directorio dedicado.
13. **Redacción del reporte.** De `account/read` se guardan solo `type` y `planType`; el schema también trae `email` y `workspaceName`, que se descartan. No se guarda SDP (lleva IPs locales, ufrag/pwd y fingerprint), ni audio, ni texto de `transcript/*` o de ítems: solo conteos y tipos. Los mensajes de error se sanean (sin `cf-ray`, ids ni bearer). `--out` es obligatorio y el procedimiento lo pone fuera del worktree. Motivo: perfil (audio y tokens de riesgo alto; prohibido publicar transcripciones) y "Límites de arquitectura" del plan.
14. **Medición.** La página calcula la energía RMS del micrófono (con `echoCancellation`) y de la pista remota con `AnalyserNode` y emite eventos crudos. El probe calcula, con pares del mismo reloj de la página, `mic-speech-end → remote-audio-start` y `mic-speech-start` en una ronda `barge-in` → `remote-audio-silence`. Los umbrales son constantes y se registran en el reporte. Las marcas del app-server (`emittedAtMs`) se guardan como contraste, pero no definen el tiempo percibido. Con n chico se reportan n, mediana y p95. No se agregan animaciones continuas: el medidor de nivel se actualiza a lo sumo a 10 Hz.
15. **Thread y herramienta seguros.** El thread se crea en un directorio temporal con dos archivos de muestra, `sandbox: read-only` y `approvalPolicy: never`. Así una tarea como "listá los archivos de esta carpeta" corre sin aprobación ni escritura. Cualquier request de aprobación que llegue se rechaza y se registra. Un turno de texto previo hace que el thread "exista" con historia antes de la llamada.
16. **Topología.** El probe escucha solo en `127.0.0.1` y en un puerto libre. `getUserMedia` funciona porque localhost es un contexto seguro. El modo principal es todo en la Mac. Correr el probe en el servidor y abrir la página por `ssh -L` también funciona y refleja la topología de V2 (el servidor negocia y la Mac pone el audio), pero es opcional.
17. **Navegador.** Se usa Chrome en la Mac porque Electron es Chromium y es el cliente desktop de V2. El reporte registra el navegador. Safari queda fuera.
18. **Registro de la decisión.** La decisión va en `docs/r4code/v1-codex-realtime.md`, corta: entorno, matriz, veredictos, bloqueos y reglas del protocolo que V2 tiene que respetar. Se enlaza desde la fila V1 del plan. El plan pide una "decisión escrita de capacidad" sobre la que se construye V2, y `docs/r4code/` es donde vive el diseño del fork. El reporte crudo va a la issue, no al repo (AGENTS.md: no commitear notas de investigación).
19. **Tests.** El orquestador del probe no lleva tests: es tooling de desarrollo y `15_testing.md` lo excluye del keep bar; su prueba es la salida de `--mock ok` y `--mock denied` con Chromium headless, adjunta a la PR. Sí se commitea un único archivo de test unitario para la parte pura del reporte (redacción y derivación de tiempos): la redacción guarda secretos (keep bar: security/secrets) y la derivación es la única evidencia de latencia que V2 vuelve a correr para comparar p95. Detalle en `05-spec-tecnica.md`.

## Design Questions

(ninguna abierta; las tres se resolvieron el 2026-12-06, ver abajo)

## Resolved Design Questions

### Q1 · Cuenta para la corrida autenticada → **D: la cuenta personal del dueño**

- **Opción elegida:** D. El dueño (ram4-dev) autorizó explícitamente, en su respuesta del 2026-12-06 a este documento, usar su cuenta personal de Codex para este ensayo y solo para él. Esa respuesta es la autorización escrita que exige el perfil; la decisión de capacidad la cita con esa fecha.
- **Rationale:** es la forma en que un usuario real de R4Code entra a Codex (trae su suscripción) y no requiere crear cuentas ni pagar un plan nuevo. El riesgo de mezclar historia se neutraliza con un `CODEX_HOME` aislado: el dueño hace `codex login` con su cuenta en un directorio dedicado, así el thread de ensayo y su rollout no aparecen en su `~/.codex` habitual. No hay motivo para otra cosa: el aislamiento cuesta un login y protege la historia normal.
- **Patrón:**

  ```ts
  // El probe nunca acepta el CODEX_HOME habitual, aunque la cuenta esté autorizada.
  if (resolve(codexHome) === resolve(home, ".codex"))
    fail(new ProbeUsageError({ reason: "codex-home-is-default" }));
  // De account/read solo se guarda el tipo de auth y el plan.
  const account = {
    authMode: read.account?.type ?? "none",
    planType: read.account?.planType ?? null,
  };
  ```

  Un fallo de acceso queda en el reporte como `{environment.codexVersion, account.authMode, account.planType, attempts[].message saneado}`: por cuenta (tipo y plan, nunca email ni id) y por versión.

- **Descartadas:** A (cuenta ChatGPT dedicada: costo y alta de cuenta sin ganancia de evidencia sobre D); B (API key con tope: no prueba el camino ChatGPT que importa para V2); C (A+B: doble costo). Si la corrida con D falla por acceso, una segunda corrida con API key queda como seguimiento a decidir por el dueño, no como parte de V1.

### Q2 · Corrida autenticada en OVH → **A: ninguna**

- **Opción elegida:** A. Toda corrida autenticada la hace el dueño en su Mac. Los agentes verifican solo con el mock local y Chromium headless, sin credenciales.
- **Rationale:** no hay token de la cuenta personal del dueño en un host compartido por varios agentes, y la negociación real sale de la misma sesión de voz que V1 necesita de todos modos.
- **Patrón:** el modo `--mock <escenario>` es el único que corre un agente. Lanza el app-server con `CODEX_HOME` temporal vacío y las URLs de realtime apuntadas al mock en `127.0.0.1`. El modo live exige `--codex-home` explícito y rechaza `~/.codex`, de modo que un agente en OVH no puede tomar por accidente la auth del host.
- **Descartada:** B (device-code login en OVH): token personal en máquina compartida y cuota consumida sin supervisión.

### Q3 · Datos de la cuenta tras la corrida → **B: conservar el `CODEX_HOME` de ensayo en la Mac, sin adjuntarlo, con `codex logout`**

- **Opción elegida:** B. El `CODEX_HOME` de ensayo (rollouts del thread, que pueden incluir transcripciones) queda solo en la Mac del dueño para que V2 pueda revisar cómo persiste Codex los ítems realtime. Al terminar se hace `codex logout`, que borra el token. Nada de ese directorio se commitea ni se sube a la issue; solo se publica el reporte redactado.
- **Rationale:** conserva evidencia cruda para V2 sin publicarla y sin dejar un token vivo.
- **Patrón:** al escribir el reporte, el probe imprime el recordatorio con el comando exacto (`CODEX_HOME=<dir> <codex-bin> logout`) y la advertencia de no adjuntar el directorio. El reporte no guarda rutas absolutas (podrían revelar el usuario local).
- **Descartadas:** A (borrar todo: pierde la evidencia cruda que V2 puede querer); C (extracto de transcripción en la issue: roza la prohibición de publicar transcripciones).

## Patterns to follow

**Actual:** el probe existente lanza el app-server y hace el handshake tipado (`packages/effect-codex-app-server/test/examples/codex-app-server-probe.ts`).

```ts
const handle =
  yield *
  spawner.spawn(ChildProcess.make(codexBin, ["app-server"], { cwd: process.cwd(), shell: false }));
const layerCodex = CodexClient.layerChildProcess(handle, { logIncoming: true, logOutgoing: true });
const initialized =
  yield *
  client.request("initialize", {
    clientInfo: { name: "effect-codex-app-server-probe", title: "…", version: "0.0.0" },
    capabilities: { experimentalApi: true, optOutNotificationMethods: null },
  });
```

**Propuesto:** el mismo arranque, con entorno mínimo y los args del servidor; los requests realtime con esquema local más `raw.request`, y las notificaciones tipadas existentes.

```ts
const handle =
  yield *
  spawner.spawn(
    ChildProcess.make(
      codexBin,
      ["app-server", "-c", "thread_unload_delay_secs=0", ...mockConfigArgs],
      {
        cwd: workspaceDir,
        shell: false,
        env: { PATH: path, HOME: home, CODEX_HOME: codexHome }, // nunca hereda OPENAI_API_KEY
      },
    ),
  );
const RealtimeStartParams = Schema.Struct({
  threadId: Schema.String,
  outputModality: Schema.Literal("audio"),
  transport: Schema.Struct({ type: Schema.Literal("webrtc"), sdp: Schema.String }),
});
yield * client.raw.request("thread/realtime/start", Schema.encodeSync(RealtimeStartParams)(params));
yield *
  client.handleServerNotification("thread/realtime/sdp", ({ sdp }) =>
    Deferred.succeed(answer, sdp),
  );
yield *
  client.handleServerNotification("thread/realtime/closed", ({ reason }) =>
    run.recordClosed(reason),
  );
```

**CLI (`17_scripts.md`):** `Command.make` con flags `--codex-home`, `--codex-bin`, `--out`, `--mock` y `--expect-version`, y la ejecución protegida con `if (import.meta.main)`.

**Mock headless (prototipo `mock.mjs`):** un servidor HTTP en `127.0.0.1` que responde `201` + `Location: …/calls/rtc_mock` + `application/sdp` y acepta o cierra el upgrade del sideband. El app-server se lanza con `-c experimental_realtime_webrtc_call_base_url="http://127.0.0.1:<port>/v1"` y `-c experimental_realtime_ws_base_url=…`.

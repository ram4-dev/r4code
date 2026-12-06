---
task: issue-2-codex-realtime-probe
type: spec-funcional
issue: https://github.com/ram4-dev/r4code/issues/2
base: 03-design-discussion-codex-realtime.md (Q1–Q3 resueltas el 2026-12-06)
---

# Spec funcional · V1 probe de llamada realtime de Codex

## Qué cambia para quién

- **El dueño** puede correr en su Mac, con su cuenta personal (autorizada el 2026-12-06 solo para este ensayo), un probe que abre una página local en Chrome, guía una llamada de voz sobre un thread de Codex con historia y escribe un reporte JSON redactado.
- **Un agente** puede correr el mismo probe contra un mock local, sin credenciales, y obtener un reporte con la misma forma (`mode: "mock"`).
- **El repo** gana una decisión escrita de capacidad (`docs/r4code/v1-codex-realtime.md`) con la matriz ya conocida y los huecos que llena la corrida del dueño.

No cambia nada para los usuarios de T3/R4Code: no hay superficie de producto (ni servidor, ni contracts, ni UI, ni mobile).

## Vocabulario

- **Probe:** el comando `vp run probe:realtime` del paquete `effect-codex-app-server`.
- **Reporte:** el JSON que escribe el probe en `--out`. Campos en [05-spec-tecnica.md § Datos](05-spec-tecnica.md#datos).
- **Veredicto:** `pass` | `fail` | `blocked` (no se pudo intentar porque falló algo previo) | `not-run` (no se intentó).
- **Ronda:** un tramo guiado de la página: `ask` (pregunta hablada), `barge-in` (interrumpir mientras Codex habla), `tool-task` (pedir una tarea con herramienta), `hangup`.

## Criterios de aceptación

Hay dos grupos. Los **headless** los verifica un agente sin credenciales y cuentan para la PR. Los **pendientes del dueño** solo se cierran en la Mac del dueño con micrófono, parlantes y su cuenta; no se cuentan como fallas del worker y la PR se entrega con ellos abiertos.

### Headless (agente, sin credenciales)

**CA-1 · Guardas de entrada.**

- Dado que se invoca el probe sin `--out`, o sin `--codex-home` ni `--mock`, o con ambos `--codex-home` y `--mock`,
  cuando arranca,
  entonces termina con código distinto de 0, imprime el uso y no lanza el app-server ni escribe archivo.
- Dado `--codex-home` que resuelve a `$HOME/.codex`,
  cuando arranca,
  entonces termina con código distinto de 0 y el mensaje `--codex-home no puede ser ~/.codex; usá un CODEX_HOME dedicado al ensayo`, sin lanzar el app-server.
- Dado `--out` que resuelve dentro del checkout del repo,
  cuando arranca,
  entonces termina con código distinto de 0 y el mensaje `--out tiene que quedar fuera del repo`.

**CA-2 · Versión fijada.**

- Dado un binario cuyo `userAgent` de `initialize` no contiene la versión esperada (por defecto `0.174.0`),
  cuando arranca,
  entonces termina con código distinto de 0 antes de crear un thread, con el mensaje `se esperaba codex 0.174.0 y se encontró <versión>`, y no escribe reporte.
- Dado `--expect-version <v>` igual a la versión del binario,
  cuando arranca,
  entonces sigue normalmente y el reporte registra esa versión en `environment.codexVersion`.

**CA-3 · El app-server no hereda credenciales del entorno.**

- Dado `OPENAI_API_KEY=sk-fake` exportado en la shell que lanza el probe en modo `--mock ok`,
  cuando el probe hace el intento websocket,
  entonces ese intento termina en `outcome: "realtime-error"` con un mensaje que contiene `requires API key auth` (prueba de que la variable no llegó al hijo).

**CA-4 · Negociación contra el mock (`--mock ok`).**

- Dado el binario 0.174.0, un `CODEX_HOME` temporal vacío creado por el probe y el mock local que acepta `/realtime/calls` y el sideband,
  cuando el probe corre `--mock ok` (abre la página en Chromium headless con micrófono falso),
  entonces termina con código 0 y el reporte tiene:
  - `mode: "mock"`, `mockScenario: "ok"`, `environment.codexVersion: "0.174.0"`, `environment.browser` no nulo, `account.authMode: "none"`, `account.planType: null`;
  - un intento `websocket` con `outcome: "realtime-error"` y `requires API key auth` en `message`;
  - un intento `webrtc` con `offerAudioSections: 1`, `outcome: "started"`, `negotiatedVersion: "v1"`, `startToStartedMs` y `startToSdpMs` numéricos, `closedReason: "requested"`, `sessionOutcome: "ended"`;
  - `verdicts`: `negotiate: "pass"`, `hangup: "pass"`, `speak`, `interrupt`, `tool-task` y `continue-text` en `"not-run"`;
  - `continuity.textTurnBefore: "not-run"` (el mock no emula el modelo de texto).
- Al terminar, el directorio temporal de `CODEX_HOME` ya no existe.

**CA-5 · Acceso denegado (`--mock denied`).**

- Dado el mock que responde `403` en `/realtime/calls` con un cuerpo que incluye `Bearer sk-live-test`, `req_abc123`, un email y un header `cf-ray`,
  cuando el probe corre `--mock denied`,
  entonces termina con código 0 (un fallo de acceso es un hallazgo, no un error del probe) y el reporte tiene:
  - el intento `webrtc` con `outcome: "realtime-error"`, `closedReason: null` (Codex 0.174.0 envía `error` y ningún `closed` cuando `/realtime/calls` rechaza la llamada; comprobado en la implementación) y un `message` no vacío que no contiene `sk-`, `Bearer`, `req_abc123`, `@` ni el valor de `cf-ray`;
  - `environment.codexVersion` y `account.authMode` presentes (fallo registrado por cuenta y versión);
  - `verdicts.negotiate: "fail"`; `speak`, `interrupt`, `tool-task` y `hangup` en `"blocked"`; `continue-text: "not-run"`.

**CA-6 · Redacción del reporte.**

- Dado cualquier reporte escrito por el probe (mock o live),
  cuando se inspecciona el archivo,
  entonces no contiene SDP (`v=0`, `a=fingerprint`, `a=ice-ufrag`, `a=candidate`), audio, texto de transcripción ni de ítems, email, nombre de workspace, ids de cuenta, tokens (`sk-`, `Bearer`, `eyJ`) ni rutas absolutas (`/Users/`, `/home/`).
- Dado un mensaje de error con tokens, ids de request/call/sesión, UUIDs, emails, `cf-ray` o rutas absolutas,
  cuando el probe lo sanea,
  entonces cada uno se reemplaza por un marcador (`<redacted>`) y el resultado tiene como máximo 300 caracteres.

**CA-7 · Derivación de tiempos.**

- Dada una secuencia de eventos de la página con reloj monótono,
  cuando el probe deriva las mediciones,
  entonces:
  - en una ronda `ask`, cada primer `remote-audio-start` posterior al último `mic-speech-end` (sin `mic-speech-start` intermedio) produce una muestra `endOfSpeechToFirstAudioMs = t(remote-audio-start) − t(mic-speech-end)`;
  - en una ronda `barge-in`, el primer `mic-speech-start` mientras el audio remoto suena produce `bargeInToSilenceMs = t(siguiente remote-audio-silence) − t(mic-speech-start)`;
  - los eventos sin par o de otras rondas no producen muestras;
  - cada serie tiene resumen `{n, medianMs, p95Ms}` (p95 por rango más cercano); con `n = 0`, `medianMs` y `p95Ms` son `null`.

**CA-8 · Decisión escrita de capacidad.**

- Dado el repo tras la PR,
  cuando se abre `docs/r4code/v1-codex-realtime.md`,
  entonces contiene: entorno probado por el agente; la autorización del dueño (cuenta personal, 2026-12-06, solo este ensayo, `CODEX_HOME` aislado); la matriz de capacidades con cada fila ya probada marcada con su evidencia y cada fila que llena la corrida del dueño marcada `pendiente del dueño` con el campo del reporte que la llena; el veredicto por operación (pendiente donde corresponda); qué bloquea V2 según qué operación falle; y las reglas de protocolo que V2 debe respetar.
- La fila V1 de `docs/r4code/plan.md` enlaza a esa página.

### Pendientes del dueño (Mac, micrófono y parlantes reales, cuenta personal)

Procedimiento único para CA-9 a CA-14 en [05-spec-tecnica.md § Procedimiento del dueño](05-spec-tecnica.md#procedimiento-del-dueño). Una sola corrida de unos 15 minutos los cubre todos.

**CA-9 · Negociación real y autorización exigida.** Dado su `CODEX_HOME` dedicado con `codex login` de su cuenta, cuando corre el probe live y abre la página en Chrome, entonces el reporte registra `environment` (versión, SO, navegador), `account.authMode` y `account.planType`, el intento `websocket` (autorización que exige con esa cuenta) y el intento `webrtc` con `outcome`, `negotiatedVersion`, tiempos de control y `verdicts.negotiate`. Si falla, el `message` saneado más versión y tipo de cuenta es el registro de "fallo de acceso por cuenta y versión"; los CA-10 a CA-12 quedan `blocked` y eso es un resultado válido de V1. **Evidencia:** `environment`, `account`, `attempts[]`, `verdicts.negotiate`.

**CA-10 · Hablar.** Dada la llamada establecida, cuando completa 5 rondas `ask`, entonces `measurements.endOfSpeechSummary.n >= 5` y `verdicts.speak` es `pass` (una muestra por ronda) o `fail`. **Evidencia:** `measurements.endOfSpeechToFirstAudioMs`, `endOfSpeechSummary`, `verdicts.speak`.

**CA-11 · Interrumpir.** Dada la llamada con Codex hablando, cuando completa 3 rondas `barge-in`, entonces `measurements.bargeInSummary.n >= 3` y `verdicts.interrupt` es `pass` o `fail`. **Evidencia:** `measurements.bargeInToSilenceMs`, `bargeInSummary`, `verdicts.interrupt`.

**CA-12 · Tarea con herramienta.** Dada la ronda `tool-task`, cuando pide en voz "listá los archivos de esta carpeta", entonces `continuity.toolTurnDuringCall` es `observed` con los tipos de ítem en `continuity.toolItemTypes`, y `verdicts.tool-task` es `pass`; si no se observa, `fail`. Cualquier pedido de aprobación se rechaza y se cuenta en `continuity.approvalRequestsDeclined`. **Evidencia:** `continuity.toolTurnDuringCall`, `toolItemTypes`, `approvalRequestsDeclined`, `verdicts["tool-task"]`.

**CA-13 · Colgar y seguir escribiendo.** Cuando aprieta "Colgar", entonces el intento `webrtc` registra `closedReason: "requested"` y `verdicts.hangup: "pass"`, el probe envía un turno de texto en el mismo thread y registra `continuity.textTurnAfterHangup` y `verdicts["continue-text"]`, más `continuity.transcriptItemsInThread`. Si cuelga antes de terminar las rondas, las operaciones no intentadas quedan `not-run` y el reporte igual se escribe. **Evidencia:** `attempts[webrtc].closedReason`, `continuity.textTurnBefore`, `textTurnAfterHangup`, `transcriptItemsInThread`, `verdicts.hangup`, `verdicts["continue-text"]`.

**CA-14 · Publicación y limpieza.** Cuando el reporte está escrito, entonces el dueño lo revisa, lo pega como comentario en la issue #2, ejecuta `codex logout` en el `CODEX_HOME` de ensayo y conserva ese directorio en su Mac sin adjuntarlo ni commitearlo. Luego la decisión escrita se completa con el reporte (tarea T6). **Evidencia:** comentario en la issue #2 y la matriz de `docs/r4code/v1-codex-realtime.md` sin filas `pendiente del dueño`.

## Errores y estados vacíos

- Fallo de acceso o de negociación: reporte con `verdicts.negotiate: "fail"` y operaciones de llamada `blocked`; código de salida 0.
- `thread/realtime/started` o `sdp` que no llega en 20 s: intento con `outcome: "timeout"`, `negotiate: "fail"`.
- El dueño cuelga sin rondas: series vacías (`n: 0`, `null`), veredictos de llamada `not-run`, reporte escrito.
- La página manda una segunda oferta con una llamada activa: `409`, sin efecto sobre la corrida.
- Sin hangup en 30 minutos: el probe cuelga solo, registra `closedReason` y escribe el reporte.
- Error de uso, guarda o versión: código distinto de 0, sin reporte.

## Anchos de pantalla

No aplica: no hay UI de producto. La página del probe es una herramienta de mantenedor para Chrome de escritorio; no tiene requisitos responsive ni de traducción.

## Fuera de alcance

- Cualquier cambio en `apps/server`, `packages/contracts`, `packages/client-runtime`, web, desktop o mobile; conectar realtime al adaptador es V2.
- Regenerar el paquete o subir `UPSTREAM_REF`.
- Websocket con audio PCM (exige API key; Q1 no la incluye) y una segunda corrida con API key.
- Mobile, relay/tunnel, corte de red, permiso de micrófono denegado, eco, Safari, tareas largas, `thread/resume` tras reiniciar el app-server.
- Corridas autenticadas en OVH o en cualquier host de agentes (Q2).
- Publicar el `CODEX_HOME` de ensayo, rollouts o transcripciones (Q3).

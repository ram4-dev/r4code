# V3 · Voz de un proveedor sobre otro harness

**Estado:** plano de control, herramientas y UI web/desktop probados de punta a punta con un OpenAI Realtime falso local (par WebRTC headless y sideband `ws`) y un harness ACP de texto falso. Audio real, micrófono real, cuenta de OpenAI real y latencias quedan `pendiente del dueño` (ver [Pendiente del dueño](#pendiente-del-dueño)).

Un thread cuyo agente no tiene voz propia (todo menos Codex, que sigue por [V2](./v2-llamada-codex.md)) recibe una llamada de OpenAI Realtime. La voz conversa audio a audio con el cliente y el harness de texto del thread ejecuta.

## Cómo viaja una llamada

```mermaid
sequenceDiagram
  participant B as Navegador / desktop
  participant S as Servidor R4Code
  participant O as OpenAI Realtime
  participant H as Harness del thread
  B->>S: threadCall.start(threadId, oferta SDP)
  S->>O: POST /realtime/calls (SDP, sesión con send_to_agent)
  O-->>S: respuesta SDP + call id
  S-->>B: respuesta SDP, voice = openai
  S->>O: sideband wss /realtime?call_id
  B-->>O: audio y oai-events (directo)
  O-->>S: function_call send_to_agent
  S->>H: mensaje del que llama (cola del thread)
  S-->>O: function_call_output "sent"
  H-->>S: turno terminado
  S-->>O: resultado confirmado + response.create
  B->>S: threadCall.hangup
  S->>O: POST /realtime/calls/{id}/hangup
```

## Decisiones que no se ven en el código

- **Quién paga.** La voz usa la clave de OpenAI guardada en **Settings → Voice** del entorno que aloja el thread, la misma del dictado en la nube. Un miembro que llama gasta la clave del dueño del entorno, igual que gasta sus proveedores al operar un thread. La UI lo dice antes de llamar (tooltip del botón) y durante la llamada.
- **El sideband vive en el servidor.** La clave nunca sale del servidor y las herramientas se ejecutan ahí, así que un cliente que se reconecta no pierde una tarea ni su resultado. El navegador sólo maneja el audio y `response.cancel` / `output_audio_buffer.clear` para interrumpir, igual que en V2.
- **Una herramienta, el permiso del que llama.** `send_to_agent` se convierte en un mensaje del que llama (`createdBy: user`, `requestedByMemberId` si es miembro) en modo cola. Corre bajo el modo de ejecución y las aprobaciones del thread; la voz no puede aprobar nada y avisa cuando el turno espera una aprobación. Antes de enviar se vuelve a comprobar que el miembro puede operar el proyecto, y el orquestador lo comprueba de nuevo si el mensaje espera en cola.
- **Correlación sin duplicados.** El `commandId` y el `messageId` salen de la llamada y del `call_id` de la herramienta, y el servidor ignora un `call_id` repetido. Colgar no envía nada: corta el seguimiento de las tareas y nunca las tareas.
- **Sólo resultados confirmados.** La herramienta responde enseguida que la tarea se envió, para que la voz siga conversando. El resultado llega cuando el turno termina: la respuesta final del agente, recortada a 4000 caracteres, como salida citada del agente (un mensaje de usuario con una línea de encuadre y el texto como string JSON), nunca como mensaje de sistema, porque puede venir de algo que el agente sólo leyó. Las instrucciones de la sesión le prohíben anunciar un resultado antes de recibirlo y enviar tareas que pida un resultado en lugar del usuario.
- **Un resultado citado bloquea las tareas hasta que la persona hable.** La marca no vale por respuesta: mientras la salida citada siga en la conversación, todo `send_to_agent` se rechaza con `not_sent` («la persona no ha pedido nada desde el último resultado; espera a que lo pida») y no se encola ni se sigue nada, aunque la voz responda a una nota del servidor (espera, fallo, tarea detenida) o al rechazo anterior. Sólo el audio que OpenAI confirma de la persona (`input_audio_buffer.committed`) limpia la marca; ninguna respuesta del modelo, ningún `response.created` o `response.done` y ningún mensaje que escriba el servidor lo hace.
- **Un thread borrado corta la llamada** (V2 o V3) en el acto, con el motivo `provider-closed`, que los clientes anteriores ya decodifican; un motivo nuevo haría fallar el stream de esos clientes. Antes, la llamada de un miembro quedaba viva hasta el período de gracia.
- **`OPENAI_BASE_URL`** cambia el destino de la voz (por defecto `https://api.openai.com/v1`). Sirve para un proxy o para un OpenAI falso en pruebas.

## Política de transcripción

R4Code no persiste audio ni transcripciones de la voz: el servidor lee del sideband sólo `response.created`, `response.done`, `response.function_call_arguments.done`, `input_audio_buffer.committed`, `input_audio_buffer.speech_started` e `input_audio_buffer.speech_stopped` (avisos de que la persona habló y de inicio y fin del habla, sin audio ni texto), y no los registra. Lo que se guarda es lo que el thread necesita para ejecutar: cada instrucción enviada queda como mensaje del que llama, visible para quien pueda leer el thread. OpenAI recibe esas instrucciones y la respuesta final de cada tarea. Lo que OpenAI conserve por su cuenta queda fuera de R4Code.

## Pendiente del dueño

Requiere micrófono, parlantes y una clave de OpenAI con acceso a `gpt-realtime`:

1. Llamada real en un thread de Claude: audio en ambos sentidos, eco con parlantes, interrupción mientras la voz habla y tarea larga durante la llamada.
2. p95 fin de habla → primer audio y barge-in → silencio frente a V1 o al cliente directo. El cliente registra `[thread-call] latency ms`.
3. Corte de red real y permiso de micrófono denegado en desktop (Electron).
4. Que una aprobación pendiente del harness se anuncie por voz y que colgar y volver a escribir no repita la última instrucción.

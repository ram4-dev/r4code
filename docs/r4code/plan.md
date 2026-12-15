# Diseño de R4Code

**Estado:** diseño general aprobado. Las 16 entregas están abiertas en el [backlog de R4Code](https://github.com/ram4-dev/r4code/issues). La base local incorpora el historial de T3 en `797fc4471c1c` y el commit inicial de R4Code. El paquete pstack proviene de [ram4-dev/pstack, cfe7e1b](https://github.com/ram4-dev/pstack/tree/cfe7e1b6130c680b41867eedf64eb6e44c6ac67d/pstack). Las skills se descubren desde el proyecto. Su [guía de diseño](../../tooling/pstack/docs/guide/04-design.md) y el [playbook por fases](../../tooling/pstack/skills/poteto-mode/playbooks/multi-phase-plan.md) guían las entregas.

## Qué debería poder hacer Ramiro

Desde la Mac elegís un proyecto alojado en tu servidor. Un PR de GitHub inicia una revisión. En el board ves qué agente trabaja, mencionás a una persona o a otro agente y recibís una pregunta. Cerrás la Mac. El servidor continúa con los tests y espera tu respuesta sólo para la acción que la necesita. Al volver, contestás desde la bandeja o el notch. En el thread podés llamar al proveedor, interrumpirlo y repreguntar mientras corre el trabajo. En tu espacio personal podés crear un bot de R4Code o abrir un chat vinculado a un bot que ya tenés en Grok Bot o dots.

## Etapas y dependencias

Los identificadores enlazan a las issues de implementación o investigación del fork. La columna «base» indica qué debe estar verificado antes de integrar el cambio. Los prototipos V1, G1 y D1 pueden empezar por separado desde el fork auditado, con estado aislado. Cada uno termina con una decisión escrita de capacidad, aunque el proveedor no ofrezca la operación.

| ID                                                                                                    | Entrega                                                | Base                                                   | Resultado verificable                                                                                                                                                                                            |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [F1](https://github.com/ram4-dev/r4code/issues/1)                                                     | Identidad de distribución y entorno de ensayo          | fork                                                   | Instalación paralela a T3 con datos y actualizador propios                                                                                                                                                       |
| [V1](https://github.com/ram4-dev/r4code/issues/2)                                                     | Ensayo de voz de Codex en el thread existente          | fork                                                   | Llamada real, interrupción y continuación por texto. [Decisión de capacidad](v1-codex-realtime.md)                                                                                                               |
| [G1](https://github.com/ram4-dev/r4code/issues/3) / [D1](https://github.com/ram4-dev/r4code/issues/4) | Dos ensayos independientes de proxy, uno por proveedor | fork                                                   | Identidad, ida y vuelta, alcance de historial y soporte de llamada documentados por cuenta. G1: [Grok Bot sin ida y vuelta probada](proxy-grok-bot.md). D1: [dots no es viable como proxy nativo](proxy-dots.md) |
| [H1](https://github.com/ram4-dev/r4code/issues/5)                                                     | Host predeterminado por proyecto                       | F1                                                     | Un segundo cliente observa trabajo durante la suspensión real de la Mac                                                                                                                                          |
| [A1](https://github.com/ram4-dev/r4code/issues/6)                                                     | Actores y acceso por proyecto                          | F1                                                     | Dos usuarios y un agente tienen permisos comprobables en el servidor                                                                                                                                             |
| [B1](https://github.com/ram4-dev/r4code/issues/7)                                                     | Board y menciones                                      | H1, A1                                                 | Humanos coordinan con agentes sin duplicar entregas                                                                                                                                                              |
| [Q1](https://github.com/ram4-dev/r4code/issues/8)                                                     | Decisiones asíncronas                                  | H1, A1                                                 | Dos clientes ven la misma pregunta mientras avanza un trabajo independiente                                                                                                                                      |
| [W1](https://github.com/ram4-dev/r4code/issues/9)                                                     | Automatización de GitHub                               | H1, A1                                                 | Un PR obtiene una revisión del SHA vigente y un fallo genera una única issue                                                                                                                                     |
| [N1](https://github.com/ram4-dev/r4code/issues/10)                                                    | Respuesta desde el notch                               | Q1                                                     | Una respuesta en macOS cierra la misma decisión en web                                                                                                                                                           |
| [V2](https://github.com/ram4-dev/r4code/issues/11)                                                    | Llamada nativa desde R4Code                            | V1, H1, A1                                             | Audio bidireccional con el proveedor desde un thread autorizado                                                                                                                                                  |
| [V3](https://github.com/ram4-dev/r4code/issues/12)                                                    | Voz de un proveedor sobre otro harness                 | V2                                                     | El mismo cliente conversa mientras el harness de texto ejecuta. [Diseño y pendientes](v3-voz-sobre-harness.md)                                                                                                   |
| [T1](https://github.com/ram4-dev/r4code/issues/13)                                                    | Bots propios por proyecto                              | A1, B1                                                 | Crear, invocar, pausar y revocar un bot con permisos acotados                                                                                                                                                    |
| [P1](https://github.com/ram4-dev/r4code/issues/14)                                                    | Chat proxy nativo para el primer proveedor viable      | G1, H1, A1                                             | Un mensaje llega al bot real y su respuesta literal aparece en R4Code                                                                                                                                            |
| [P2](https://github.com/ram4-dev/r4code/issues/15)                                                    | Segundo proveedor y paridad por capacidad              | P1 y ensayo del proveedor (bloqueado para dots por D1) | La UI muestra lo que esa cuenta puede hacer y dónde se conserva la conversación                                                                                                                                  |
| [R1](https://github.com/ram4-dev/r4code/issues/16)                                                    | Recorrido integrado y distribución                     | entregas habilitadas                                   | Un usuario completa el recorrido y recupera el proyecto tras una desconexión                                                                                                                                     |

## Límites de arquitectura

El servidor del entorno posee workspace, procesos y estado durable. La Mac posee micrófono, parlantes y permisos de macOS. El cliente comparte suscripciones y reconexión en [client-runtime](../../packages/client-runtime). Los cambios de protocolo entran en [contracts](../../packages/contracts). Web y Electron comparten el flujo de chat. En móvil se revisan ambos clientes, React Native y Nitro, y se habilita cada operación cuando la plataforma la soporte. La experiencia también contempla entorno remoto, acceso directo o relay, navegación por teclado, lectores de pantalla y traducciones.

Consideramos derivar todo el board de los threads. Eso funciona para mostrar actividad pero pierde mensajes humanos sin ejecución y confunde pertenencia al proyecto con acceso a una conversación privada. Elegimos guardar mensajes y miembros del board en el servidor, enlazar los threads por ID y derivar de éstos sólo el estado del trabajo. Para bots personales, el proveedor conserva el bot y su historial canónico. R4Code guarda el vínculo y el tramo efectivamente sincronizado. Esta decisión permite distinguir un canal nuevo al mismo bot de un espejo del chat original.

| Operación propuesta             | Dueño y regla                                                                                                                                                                                                                                               |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Elegir entorno y abrir proyecto | Cliente guarda la preferencia. El servidor valida acceso al proyecto y declara capacidades/versiones. Un host desconectado deja el proyecto visible y en estado offline.                                                                                    |
| Publicar y mencionar            | El servidor acepta un comando con proyecto, autor autenticado, ID de cliente y destinatarios resueltos. Publicación y entregas pendientes se guardan juntas. Una mención sólo despierta un thread autorizado.                                               |
| Abrir y responder decisión      | La pregunta lleva thread, acción dependiente, tipo, versión y destinatarios. Responder requiere versión vigente. La primera respuesta válida fija el resultado. El proveedor confirma la aplicación o la deja pendiente para el siguiente turno.            |
| Invocar workflow                | Verificación de firma en el ingreso, deduplicación por instalación y delivery. El efecto externo tiene su propia clave por repo, acción y SHA u origen del fallo.                                                                                           |
| Iniciar llamada                 | El servidor autoriza sobre un thread y devuelve la negociación del transporte compatible. La sesión de audio es efímera. El trabajo del thread y las autorizaciones sobreviven al cierre de la llamada.                                                     |
| Enviar a un bot externo         | Credencial con referencia opaca por cuenta. Mapear cuenta, bot y conversación remota a un vínculo local privado. La bandeja de salida conserva el ID local y la confirmación remota. Tras un envío de resultado incierto se reconcilia antes de reintentar. |

Reusar la transacción de eventos, recibos y efectos de [orchestration-v2](../../apps/server/src/orchestration-v2) donde la acción pertenezca al thread. El checkpoint de un workflow y el cursor de sincronización de un conector tienen dueños diferentes. Las migraciones deben conservar proyecciones existentes y decodificar eventos retenidos. Una base anterior se prueba en copia aislada con un cliente de la versión anterior. Los logs registran correlación, causa, latencia y resultado. El audio crudo, los secretos y el contenido de conversaciones privadas quedan fuera de esos logs.

## Acceso y superficies

| Actor                       | Acceso previsto                                                                                     | Comprobación                                                                                                              |
| --------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Dueño del entorno           | Emparejar y revocar dispositivos, administrar instalaciones y miembros                              | Revocar una sesión corta su acceso al reconectar y durante una suscripción abierta                                        |
| Miembro del proyecto        | Leer, publicar, invitar, despertar agentes y responder decisiones son permisos separados            | Un lector puede seguir el board sin ejecutar agentes. Un miembro de otro proyecto no enumera participantes ni lee eventos |
| Agente o bot propio         | Identidad de servicio y herramientas limitadas al proyecto, presupuesto y modo concedidos           | Una mención no eleva permisos ni habilita autoaprobación. Pausar corta nuevos trabajos                                    |
| Invitado                    | Alcance del recurso compartido y aprobación de mensajes según T3                                    | Un guest link de un thread no concede acceso al board                                                                     |
| Conector externo            | GitHub App por instalación y repos seleccionados. Proxy por identidad de usuario y cuenta vinculada | Desvincular cancela nuevas entregas. Un mensaje privado llega al board sólo por acción explícita                          |
| Dispositivo con notch o voz | Opera con la identidad emparejada. Permisos de notificaciones y micrófono independientes            | Una respuesta de un dispositivo revocado falla. Frente a pantalla bloqueada se ocultan texto y acciones sensibles         |

Navegación propuesta: selector de host en proyecto; Board, Decisiones y Automatizaciones dentro del proyecto; Bots personales en el espacio de cuenta; llamada junto al compositor del thread compatible. El board muestra quién escribió y qué acción inició. Una decisión muestra qué trabajo espera y qué sigue ejecutándose. Un proxy muestra proveedor, cuenta, origen, estado de envío y alcance del historial. Cada pantalla contempla carga inicial, vacío, offline, error recuperable y permiso revocado. Los cambios de estado se anuncian sin depender del color. El notch ofrece abrir el thread cuando falta información para decidir.

## Trabajo verificable por entrega

En cada entrega marcar cinco casillas: dependencia verificada, alcance de archivos, comportamiento implementado, recorrido real aprobado y medición registrada. Las rutas siguientes indican los módulos a extender. Los valores de rendimiento son presupuestos iniciales para discutir, no mediciones del producto. Antes y después se usa el mismo host, fixture y red. En operaciones ya existentes se investiga una regresión p95 superior al 20 %. En caminos nuevos se toma como referencia la operación directa del proveedor o de T3. Para eventos externos se mide por separado el tiempo del proveedor y el agregado por R4Code.

### F1 · Identidad e instalación

Identidad, rutas, instalación y decisiones: [distribucion.md](distribucion.md).

- [ ] Revisar branding, identificadores, canal de releases, rutas de datos/secretos y migraciones en desktop, servidor, packaging y CLI. Conservar el aviso MIT original de t3code (`LICENSES/MIT-t3code.txt`) y los avisos de terceros; el fork se distribuye bajo GPL-3.0 ([licencia](licencia.md)). Decidir por separado dominio, relay, firma y distribución móvil.
- [ ] Instalar ambas variantes en un usuario de prueba. Crear un proyecto con cada una y comprobar destino de datos, actualización y desinstalación. Medir arranque en frío de cada variante.

### V1 · Viabilidad de llamada nativa

- [ ] Probar el app-server de Codex con versión fijada y una cuenta de ensayo. La auditoría del binario 0.174.0 encontró `thread/realtime/start` con `threadId`, salida audio y transporte WebRTC. Los esquemas de T3 incluyen notificaciones de SDP y audio. Conservar versión, autorización exigida y resultado de la negociación.
- [ ] Hablar e interrumpir con micrófono y parlantes reales, pedir una tarea con herramienta, colgar y seguir escribiendo en el mismo thread. Medir desde fin de habla a primer audio y desde interrupción a silencio. Un fallo de acceso se registra por cuenta y versión. [Protocolo en T3](../../packages/effect-codex-app-server)

### G1 y D1 · Dos ensayos de proxy

- [ ] Ejecutar el mismo guion por separado para Grok Bot y dots en cuentas de ensayo. Vincular por ID estable si existe, verificar identidad y probar un DM autorizado. En Grok evaluar también rutina con webhook y herramienta de retorno autenticada. Un acuse de la rutina demuestra recepción, no entrega de respuesta ni acceso al historial. [Skill de Grok](../../tooling/pstack/skills/make-bot-ui/SKILL.md) La decisión de capacidad de Grok Bot vive en [proxy-grok-bot.md](proxy-grok-bot.md). G1 cerró con evidencia documental, sin ensayo con la cuenta. Enviar, respuesta literal y retorno quedaron bloqueados hasta que el dueño haga los pasos de la app oficial. Con D1 no viable, P1 no tiene hoy proveedor viable.
- [ ] Enviar desde R4Code, recibir respuesta literal, continuar desde la app oficial, cerrar el cliente y volver. Comprobar si el mensaje externo vuelve, si llegan eventos espontáneos y si se recuperan mensajes previos. Repetir tras revocación y reintento. Un canal sin sincronización completa se etiqueta como tal.
- [ ] Evaluar por separado llamada con ese bot real y retorno de audio. Una API genérica de voz no prueba esa identidad. Si hace falta un puente con UI oficial, validar soporte, autenticación en perfil dedicado, reinicio y límites antes de desarrollar el conector. Registrar capacidades, duplicados y latencia adicional para cada transporte. [Grok Bot](https://docs.grok.com/grok-bot/chat-and-collaboration) · [dots](https://help.openai.com/en/articles/20001530-getting-started-with-your-dot)

D1 se cerró sin ensayo con cuenta por decisión del dueño. La [decisión de capacidad de dots](proxy-dots.md) explica el veredicto y qué lo reabriría. G1 también se cerró sin ensayo con cuenta; los puntos anteriores quedan pendientes para repetirlo con la cuenta.

### H1 · Servidor por defecto

- [ ] Extender selección y reconexión de entorno en client-runtime y Settings. Reusar el servicio de usuario y pairing. Repositorio, worktrees, dependencias y proveedor deben existir en el host. El usuario puede cambiar o quitar el predeterminado.
- [ ] Iniciar trabajo, suspender físicamente el cliente Mac y observar avance desde otro dispositivo. Reiniciar el host por separado y documentar qué workflow reanuda, qué turno necesita intervención y cómo se muestra. Medir tiempo de reconexión hasta el estado vigente. [Servicio actual](../user/background-service.md)

Estado: la preferencia vive en la configuración del cliente (`projectDefaultEnvironments`, por clave lógica de proyecto) y se edita en Settings → Projects → Default machine ([guía](../user/project-settings.md#default-machine)). El host desconectado conserva la selección. Resumen de reanudación tras reiniciar el host en [Servicio actual](../user/background-service.md#after-the-host-restarts). Pendiente del dueño, sólo con hardware: suspensión física de la Mac con un segundo dispositivo físico observando.

### A1 · Identidades y permisos

- [ ] Extender contratos, auth, persistencia y política del servidor. Mantener el acceso del dueño para proyectos previos. Administrar miembros y roles en Settings. Revocar capacidades en RPC, MCP, suscripciones y entrega diferida.
- [ ] Intentar la misma acción con dos proyectos, dos personas, un agente y un dispositivo revocado. Verificar cada rechazo también desde API directa y medir costo de autorización en la lectura del proyecto. [Auth actual](../internals/04_environment-auth.md)

### B1 · Board compartido

- [ ] Extender UI de proyecto, client-runtime, servicios y herramientas MCP. Portar del prototipo t3-board la resolución de menciones y el límite de respuestas entre agentes. Identificar canales por proyecto estable. Exponer publicación, lectura por cursor, búsqueda de participantes y mención. Mantener la CLI como cliente del mismo servicio.
- [ ] Un humano publica, otro observa y sólo el agente mencionado se despierta. Cortar la conexión después del envío y antes del acuse. Tras reconectar se ve una publicación y una entrega por destinatario. Medir publicación a visibilidad en el segundo cliente.

### Q1 · Decisiones que admiten trabajo en paralelo

- [ ] Reusar la bandeja de workflows y preservar en adapters la diferencia entre consulta y autorización obligatoria. Una pregunta tiene estados abierta, respondida, retirada o vencida. Registrar aparte la entrega de la respuesta al harness. La UI distingue «respuesta recibida» de «aplicada al turno».
- [ ] Hacer que el agente pregunte y continúe tests mientras espera. Responder desde dos clientes a la vez y reiniciar el servidor entre persistir y entregar. Una respuesta gana y la acción protegida sólo ocurre con aprobación válida. Medir demora de propagación. [Bandeja y señales](../user/workflows.md)

### W1 · Recetas para GitHub

- [ ] Extender Workflows, scheduledTasks y source-control-github. En Automatizaciones elegir instalación, repo, evento y permisos de publicación. Separar lectura de PR, publicación de review y creación de issue. Usar ingreso HTTPS autenticado, verificar firma sobre el cuerpo original y persistir antes del acuse. PRs de forks se procesan en un contexto sin secretos de publicación accesibles al código del PR.
- [ ] En un repo de ensayo disparar una revisión por apertura y por nuevo SHA. Reentregar el mismo evento, probar firma inválida y provocar caída después de publicar. Confirmar un efecto por versión y una issue por fallo, con reconciliación si se perdió el acuse. Medir p95 del acuse bajo el límite de 10 s de GitHub. [Guía de entregas](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks)

### N1 · Notch bidireccional

- [ ] Implementar adaptador de escritorio sobre la bandeja Q1. Probar el mecanismo de extensión de Vorssaint. Si sólo permite mostrar avisos, probar acción de respuesta de macOS y distinguir ambas superficies en la configuración. Incorporar opt-in, silencio, expiración y enlace al contexto.
- [ ] En Mac real recibir una pregunta, responder sin abrir el thread y verificar el resultado en web. Probar denegación de permiso, pantalla bloqueada y pregunta ya contestada. Medir tiempo de aparición y de cierre en los demás clientes.

### V2 y V3 · Llamadas de producto

- [ ] V2 conecta el ID del thread con el adaptador de Codex, negociación RPC y controles de llamada en web/desktop. Estados visibles: conectando, en llamada, reconectando, terminada, sin acceso. Permitir silenciar, interrumpir y colgar. Mantener el audio fuera del log durable y establecer la política de transcripción antes de persistirla. En móvil verificar soporte de transporte y micrófono antes de ofrecer el botón.
- [ ] V3 incorpora proveedor de audio bidireccional sobre un harness de texto que admita enviar y observar resultados. Mostrar quién habla, quién ejecuta y qué cuenta paga el audio. Correlacionar llamadas de herramientas con el hilo y aplicar el permiso de ejecución del usuario. El adaptador verbaliza resultados confirmados y puede escuchar mientras el harness trabaja.
- [ ] Probar cada modalidad con proveedor real, eco, interrupción, corte de red, permiso de micrófono denegado y tarea larga. Interrumpir audio no cancela la tarea. Colgar no duplica una instrucción. Usar p95 fin-de-habla a primer audio y barge-in a silencio frente a V1 o al cliente directo. Un ensayo de Replay cubre estados de UI, sin sustituir la llamada real.

### T1 · Bots propios

- [ ] En el proyecto crear, editar, pausar y archivar un bot con nombre, instrucciones, identidad, harness, herramientas y cantidad máxima de ejecuciones concurrentes. Emitir eventos con identidad del bot y del actor que lo invocó. Las credenciales quedan como referencias en el host.
- [ ] Mencionar al bot desde B1, observar quién ejecuta y verificar aislamiento entre proyectos. Pausar durante una cola y comprobar el destino del trabajo en curso. Medir mención a comienzo de ejecución.

### P1 y P2 · Chats proxy de la cuenta real

- [ ] Entregar primero el conector cuyo ensayo pruebe ida y vuelta. Reutilizar el compositor y la lista de conversaciones con una identidad remota vinculada. Mostrar historial confirmado, cursor, «enviando», «confirmado», «resultado incierto» y «reconectar cuenta». El proveedor conserva memoria y permisos. Los chats personales empiezan privados.
- [ ] Incorporar el segundo proveedor con sus capacidades reales. Habilitar directorio automático, sincronización externa, adjuntos o llamada al bot sólo cuando el ensayo correspondiente los pruebe. Si únicamente se pueden enlazar bots individualmente, exponer «Vincular bot». Si el proveedor bloquea el retorno, esa entrega queda bloqueada.
- [ ] Repetir el guion de G1 sobre el build distribuible, con eventos fuera de orden, dos cuentas y cierre de sesión. Medir ida y vuelta y retraso de sincronización. Exigir cero cruces de cuenta y cero mensajes duplicados en el escenario de reconexión.

### R1 · Validación del conjunto

- [ ] Desde el servidor desplegable ejecutar PR → revisión → mención → pregunta → respuesta en otro dispositivo. Reiniciar, reconectar, comprobar visibilidad, actividad y estado de la decisión. Ejecutar el recorrido de voz y la prueba por bot en sus cuentas de ensayo.
- [ ] Por cambio correr unitarias e integración afectadas, typecheck, lint, build y E2E por la entrada desplegable. Para UI, evidencia en el cliente real y revisión de Ramiro antes de merge. Medir sobre la misma carga que en trunk, con p95 y tasa de error. Documentar migración, restauración desde backup, revocación, desactivación por capacidad y vuelta a la última versión compatible. [Runbook](../operations/00_development.md) · [Operación de release](../operations/06_release-operations.md) · [Manifiesto del release](release-manifest.json) · [Pruebas de T3](../internals/15_testing.md)

## Seguimiento en GitHub

Cada entrega tiene una issue con su alcance, módulos, permisos, dependencias y evidencia de cierre. Las relaciones obligatorias figuran como bloqueos en GitHub. Para P1 alcanza con un ensayo de proveedor viable. P2 requiere el ensayo del proveedor restante. En R1 se agregan las pruebas de las capacidades incluidas en el release. Las investigaciones registran el resultado por capacidad y las limitaciones observadas antes de habilitar el trabajo de producto.

## Decisiones de la revisión con Codex

Astra y Sol coincidieron en proyectar las preguntas existentes en una sola bandeja. Para una pregunta de workflow se conserva el dueño y la señal de respuesta del workflow. Para una pregunta nativa se conserva la solicitud del proveedor. Sólo una consulta independiente entre hilos necesita un registro propio. Si tras reiniciar ya no existe la solicitud nativa, la UI indica que la respuesta quedó sin aplicar y ofrece continuar el hilo.

La autorización de entorno de T3 admite operaciones que ejecutan código como el usuario del sistema. Un permiso de proyecto limita las operaciones del servidor, pero un shell compartido seguiría pudiendo leer los recursos de ese usuario. Para equipos con distintos niveles de confianza, separar host, usuario de sistema o sandbox con credenciales y worktrees aislados antes de habilitar terminales o agentes con ejecución. Probar lectura cruzada tanto por RPC como desde una herramienta del agente.

La interfaz de voz de V3 mantiene audio a audio con el proveedor que atiende la llamada. El harness de texto actúa como herramienta. Un pipeline de dictado y lectura puede seguir disponible como función existente, y queda fuera del criterio de aceptación de voz realtime. Para el notch se agrega prueba física con pantalla externa, aplicación en fullscreen y VoiceOver. Para el proxy se agrega prueba de eco: el reflejo del envío original se asocia al mensaje local y no dispara una segunda entrega.

# Capacidad de proxy · Grok Bot (G1)

**Estado:** fase A: documental. Ensayo y evidencia en la [issue #3](https://github.com/ram4-dev/r4code/issues/3).

## Veredictos

`soportado | parcial | no soportado | bloqueado | no probado | pendiente de cuenta`. `bloqueado` y `no probado` llevan siempre un motivo.

## Entorno probado

- Cuenta (alias, nunca el email) y plan: pendiente de cuenta.
- App oficial de Grok Bot (versión) y macOS: pendiente de cuenta.
- Entorno R4Code (nombre y versión): pendiente de cuenta.
- Bot (nombre, primario sí o no, ID del Share link): pendiente de cuenta.
- Fecha y runs usados de 30: pendiente de cuenta.

## Matriz

La columna "Documentado" cita páginas de `https://docs.grok.com/grok-bot/<página>`, leídas el 2026-12-06. "Lat. proveedor" va de `t0` del POST a `createdAt` del mensaje en R4Code. "Lat. R4Code" no aplica en G1 porque no hay conector.

| Operación               | Transporte                     | Documentado                                                                                                                                                                             | Observado           | Veredicto                                           | Duplicados          | Lat. proveedor      | Lat. R4Code            | Alcance sync        | Condición           |
| ----------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | --------------------------------------------------- | ------------------- | ------------------- | ---------------------- | ------------------- | ------------------- |
| identidad               | rutina webhook                 | Cada rutina pertenece a un bot, hasta 50 por bot (routine-triggers). ID estable solo en el Share link `grokbot://app/v1/prompt?id=<bot-id>` (bots).                                     | pendiente de cuenta | pendiente de cuenta                                 | pendiente de cuenta | pendiente de cuenta | n/a (sin conector, P1) | pendiente de cuenta | pendiente de cuenta |
| identidad               | MCP de R4Code                  | La conexión MCP es compartida por todos los bots de la cuenta (nota de la entrada Grok Bot de R4Code, computer-and-apps).                                                               | pendiente de cuenta | pendiente de cuenta                                 | pendiente de cuenta | pendiente de cuenta | n/a (sin conector, P1) | pendiente de cuenta | pendiente de cuenta |
| enviar                  | rutina webhook                 | POST con `Authorization: Bearer`. `200` = aceptado o filtrado, no respondido (routine-triggers#webhooks).                                                                               | pendiente de cuenta | pendiente de cuenta                                 | pendiente de cuenta | pendiente de cuenta | n/a (sin conector, P1) | pendiente de cuenta | pendiente de cuenta |
| respuesta literal       | rutina webhook → app oficial   | La respuesta aparece en el chat de la app (chat-and-collaboration).                                                                                                                     | pendiente de cuenta | pendiente de cuenta                                 | pendiente de cuenta | pendiente de cuenta | n/a (sin conector, P1) | pendiente de cuenta | pendiente de cuenta |
| retorno                 | MCP de R4Code                  | Grok Bot es cliente MCP (Streamable HTTP, OAuth) (computer-and-apps). Sin ejemplo documentado de rutina → herramienta de retorno.                                                       | pendiente de cuenta | pendiente de cuenta                                 | pendiente de cuenta | pendiente de cuenta | n/a (sin conector, P1) | pendiente de cuenta | pendiente de cuenta |
| continuar               | app oficial                    | Bots y conversaciones se sincronizan entre dispositivos con sesión (faq).                                                                                                               | pendiente de cuenta | pendiente de cuenta                                 | pendiente de cuenta | pendiente de cuenta | n/a (sin conector, P1) | pendiente de cuenta | pendiente de cuenta |
| eco del mensaje externo | app oficial → R4Code           | sin documentación                                                                                                                                                                       | pendiente de cuenta | pendiente de cuenta                                 | pendiente de cuenta | pendiente de cuenta | n/a (sin conector, P1) | pendiente de cuenta | pendiente de cuenta |
| cerrar y volver         | rutina webhook + MCP           | sin documentación (si la rutina corre con la app cerrada)                                                                                                                               | pendiente de cuenta | pendiente de cuenta                                 | pendiente de cuenta | pendiente de cuenta | n/a (sin conector, P1) | pendiente de cuenta | pendiente de cuenta |
| historial previo        | R4Code                         | Sin API de lectura. Única exportación: transcripción de llamada (faq).                                                                                                                  | pendiente de cuenta | pendiente de cuenta                                 | pendiente de cuenta | pendiente de cuenta | n/a (sin conector, P1) | pendiente de cuenta | pendiente de cuenta |
| espontáneos             | app oficial / MCP              | Solo el bot primario escribe por iniciativa propia (initiative).                                                                                                                        | pendiente de cuenta | pendiente de cuenta                                 | pendiente de cuenta | pendiente de cuenta | n/a (sin conector, P1) | pendiente de cuenta | pendiente de cuenta |
| reintento incierto      | rutina webhook / MCP           | Sin clave de idempotencia ni reintentos documentados. Fuente secundaria: 8 s, un intento (`tooling/pstack/skills/make-bot-ui/SKILL.md`).                                                | pendiente de cuenta | pendiente de cuenta                                 | pendiente de cuenta | pendiente de cuenta | n/a (sin conector, P1) | pendiente de cuenta | pendiente de cuenta |
| revocación              | rutina webhook                 | Sin rotación ni revocación de la clave (routine-triggers). Se revoca borrando la rutina.                                                                                                | pendiente de cuenta | pendiente de cuenta                                 | pendiente de cuenta | pendiente de cuenta | n/a (sin conector, P1) | pendiente de cuenta | pendiente de cuenta |
| revocación              | MCP de R4Code                  | Los conectores se quitan en la app o en el servicio fuente (approvals-security-and-privacy). En R4Code: Settings → Sharing & access.                                                    | pendiente de cuenta | pendiente de cuenta                                 | pendiente de cuenta | pendiente de cuenta | n/a (sin conector, P1) | pendiente de cuenta | pendiente de cuenta |
| DM                      | Slack / X Chat / email del bot | El DM a un bot personal desde Slack responde en el chat de la app, no en Slack (chat-and-collaboration). Trigger "Bot email": remitentes no autenticados se ignoran (routine-triggers). | pendiente de cuenta | pendiente de cuenta                                 | pendiente de cuenta | pendiente de cuenta | n/a (sin conector, P1) | pendiente de cuenta | pendiente de cuenta |
| voz en app              | voz en app                     | Voice chat dentro de la app, un bot a la vez, móvil v1.18+ (mobile).                                                                                                                    | pendiente de cuenta | pendiente de cuenta                                 | pendiente de cuenta | pendiente de cuenta | n/a (sin conector, P1) | pendiente de cuenta | pendiente de cuenta |
| retorno de audio        | voz en app                     | sin documentación                                                                                                                                                                       | pendiente de cuenta | pendiente de cuenta                                 | pendiente de cuenta | pendiente de cuenta | n/a (sin conector, P1) | pendiente de cuenta | pendiente de cuenta |
| puente UI oficial       | —                              | sin documentación de soporte                                                                                                                                                            | no se prueba        | bloqueado: sin soporte documentado                  | —                   | —                   | n/a (sin conector, P1) | n/a                 | —                   |
| llamada telefónica      | teléfono                       | Solo EE. UU., con confirmación (mobile).                                                                                                                                                | no se prueba        | no probado: fuera de alcance por decisión del dueño | —                   | —                   | n/a (sin conector, P1) | n/a                 | —                   |
| límites                 | rutina webhook                 | 300 runs/h global, 200/h por rutina, 20 registros de ejecución; `Automation run rate limit exceeded` sin reintento (routine-triggers).                                                  | pendiente de cuenta | pendiente de cuenta                                 | pendiente de cuenta | pendiente de cuenta | n/a (sin conector, P1) | pendiente de cuenta | pendiente de cuenta |

## Qué bloquea P1/P2

| Operación requerida     | Entrega | Veredicto           | Efecto (bloquea / degrada / etiqueta)                                                              |
| ----------------------- | ------- | ------------------- | -------------------------------------------------------------------------------------------------- |
| retorno                 | P1      | pendiente de cuenta | Bloquea P1 para Grok Bot si no es soportado ni parcial. P1 puede avanzar con dots si D1 lo prueba. |
| enviar                  | P1      | pendiente de cuenta | Bloquea P1 si no es soportado.                                                                     |
| respuesta literal       | P1      | pendiente de cuenta | Bloquea P1 si no es soportado.                                                                     |
| reintento incierto      | P1      | pendiente de cuenta | Degrada si duplica sin deduplicar: P1 reconcilia antes de reintentar.                              |
| cerrar y volver         | P1      | pendiente de cuenta | Degrada si la rutina no corre con la app cerrada: "requiere la app abierta".                       |
| historial previo        | P1      | pendiente de cuenta | Etiqueta "sin sincronización completa" si no es completo. No bloquea.                              |
| eco del mensaje externo | P1      | pendiente de cuenta | Etiqueta "sin sincronización completa" si no es completo. No bloquea.                              |
| continuar               | P1      | pendiente de cuenta | Etiqueta "sin sincronización completa" si no es completo. No bloquea.                              |
| voz en app              | P2      | pendiente de cuenta | Si no sale de la app, junto con el retorno de audio, P2 no habilita la llamada al bot.             |
| retorno de audio        | P2      | pendiente de cuenta | Si no sale de la app, junto con la voz en app, P2 no habilita la llamada al bot.                   |
| identidad               | P1      | pendiente de cuenta | Condición: si solo existe por cuenta en MCP, P1 mapea rutina → bot localmente.                     |

## Cómo repetir el ensayo

Lo ejecuta una sesión en la Mac del dueño, con mensajes sintéticos con ID de correlación y un tope de 30 runs. Las claves y URLs de la rutina nunca salen de la Mac ni aparecen en registros o capturas.

1. Preparación: registrar el entorno, elegir el bot con autorización del dueño, crear el thread "G1 retorno", conectar Grok Bot al MCP de R4Code y crear la rutina webhook "G1 ensayo".
2. Identidad: comparar el nombre que declara el retorno con el bot elegido y el cliente en Settings → Sharing & access.
3. Enviar, respuesta literal y retorno: tres envíos con 30 s o más entre cada uno.
4. Continuar y eco: el dueño escribe en la app y se mira qué llega a R4Code con y sin pedido explícito.
5. Cerrar y volver: un envío con la app oficial cerrada y revisión al reabrir.
6. Historial previo: un envío que pide al bot el cid G1 anterior que ve.
7. Reintento incierto: un envío cortado por timeout y su repetición con el mismo cid.
8. DM oficial: un mensaje por cada canal conectado al bot.
9. Voz: el dueño pide al bot por voice chat que diga un cid.
10. Espontáneos: contar los mensajes no pedidos en la app y en R4Code al cerrar la ventana.
11. Revocación: borrar la rutina, revocar la concesión MCP y reintentar ambos caminos.
12. Límites: contar los runs usados.

El guion completo vive en la [issue #3](https://github.com/ram4-dev/r4code/issues/3).

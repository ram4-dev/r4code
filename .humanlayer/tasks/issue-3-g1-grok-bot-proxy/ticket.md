# Issue #3 · G1 · Verificar ida y vuelta e historial con un Grok Bot de la cuenta real

Autor: ram4-dev (dueño). Labels: complexity:high. Repo: ram4-dev/r4code

## Resultado esperado

Probar un DM autorizado y, si está disponible, una rutina con retorno autenticado. El bot elegido debe conservar su identidad. Repetir un envío incierto y registrar si el mensaje reaparece en el chat oficial. Caracterizar por separado voz, historial anterior y respuestas espontáneas.

## Dependencias

Puede empezar desde el fork auditado.

## Módulos de partida

`apps/server/src/mcp`, `tooling/pstack/skills/make-bot-ui`.

## Aceptación y evidencia

- [ ] Vincular un Grok Bot existente, confirmar su identidad y probar el canal elegido con una cuenta de ensayo.
- [ ] Enviar desde R4Code, recibir respuesta literal, continuar desde la app oficial, cerrar el cliente y volver. Comprobar si el mensaje externo vuelve, si llegan eventos espontáneos y si se recuperan mensajes previos. Repetir tras revocación y reintento. Un canal sin sincronización completa se etiqueta como tal.
- [ ] Evaluar por separado llamada con ese bot real y retorno de audio. Una API genérica de voz no prueba esa identidad. Si hace falta un puente con UI oficial, validar soporte, autenticación en perfil dedicado, reinicio y límites antes de desarrollar el conector. Registrar capacidades, duplicados y latencia adicional para cada transporte.
- [ ] Adjuntar la matriz de capacidades, el entorno probado y el veredicto por operación. Identificar qué bloquea la entrega de producto si la prueba falla.

[Diseño aprobado de R4Code](https://github.com/ram4-dev/r4code/blob/main/docs/r4code/plan.md)

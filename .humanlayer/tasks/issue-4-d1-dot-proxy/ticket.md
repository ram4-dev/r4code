# #4 D1 · Verificar ida y vuelta e historial con un dot de la cuenta real

Autor: ram4-dev (dueño). Labels: complexity:high.

## Resultado esperado

Vincular un dot existente de una cuenta de ensayo por un canal admitido. Comprobar qué puede leer y escribir la cuenta delegada y cómo revocarla. Caracterizar por separado la continuidad en ChatGPT y la llamada con ese dot.

## Dependencias

Puede empezar desde el fork auditado.

## Módulos de partida

`apps/server/src/mcp`, `apps/desktop/src/preview`.

## Aceptación y evidencia

- [ ] Vincular un dot existente, confirmar su identidad y probar el canal elegido con una cuenta de ensayo.
- [ ] Enviar desde R4Code, recibir respuesta literal, continuar desde la app oficial, cerrar el cliente y volver. Comprobar si el mensaje externo vuelve, si llegan eventos espontáneos y si se recuperan mensajes previos. Repetir tras revocación y reintento. Un canal sin sincronización completa se etiqueta como tal.
- [ ] Evaluar por separado llamada con ese bot real y retorno de audio. Una API genérica de voz no prueba esa identidad. Si hace falta un puente con UI oficial, validar soporte, autenticación en perfil dedicado, reinicio y límites antes de desarrollar el conector. Registrar capacidades, duplicados y latencia adicional para cada transporte.
- [ ] Adjuntar la matriz de capacidades, el entorno probado y el veredicto por operación. Identificar qué bloquea la entrega de producto si la prueba falla.

[Diseño aprobado de R4Code](https://github.com/ram4-dev/r4code/blob/main/docs/r4code/plan.md)

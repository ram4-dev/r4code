# V1 · Probar una llamada realtime de Codex sobre un thread existente

Issue: https://github.com/ram4-dev/r4code/issues/2 · autor ram4-dev · complexity:high

## Resultado esperado

Usar micrófono y cuenta de ensayo con permiso explícito. Registrar versión, transporte negociado y continuidad de la herramienta sin guardar audio o credenciales.

## Dependencias

Puede empezar desde el fork auditado.

## Módulos de partida

`packages/effect-codex-app-server`, `apps/server/src/orchestration-v2`.

## Aceptación y evidencia

- [ ] Probar el app-server de Codex con versión fijada y una cuenta de ensayo. La auditoría del binario 0.174.0 encontró `thread/realtime/start` con `threadId`, salida audio y transporte WebRTC. Los esquemas de T3 incluyen notificaciones de SDP y audio. Conservar versión, autorización exigida y resultado de la negociación.
- [ ] Hablar e interrumpir con micrófono y parlantes reales, pedir una tarea con herramienta, colgar y seguir escribiendo en el mismo thread. Medir desde fin de habla a primer audio y desde interrupción a silencio. Un fallo de acceso se registra por cuenta y versión.
- [ ] Adjuntar la matriz de capacidades, el entorno probado y el veredicto por operación. Identificar qué bloquea la entrega de producto si la prueba falla.

[Diseño aprobado de R4Code](https://github.com/ram4-dev/r4code/blob/main/docs/r4code/plan.md)

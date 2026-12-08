---
task: issue-3-g1-grok-bot-proxy
type: tareas
specs: 04-spec-funcional-grok-bot-proxy.md, 05-spec-tecnica-grok-bot-proxy.md
---

# Tareas · G1 · Ensayo de proxy con un Grok Bot

Orden: T1 y T2 pueden correr en paralelo. T3 necesita T1 y el informe de T2. T4 cierra.

**Acopladas:** T1 y T3 escriben el mismo archivo (`docs/r4code/proxy-grok-bot.md`). Las hace el mismo implementador.

## T1 · Documento de capacidad, fase A (implementador)

- **Archivos:** `docs/r4code/proxy-grok-bot.md` (nuevo), `docs/r4code/plan.md` (una frase).
- **Estado que escribe:** la matriz versionada y su enlace desde el plan.
- **Qué hacer:** crear el documento con la estructura de spec técnica §2.2, en ese orden de secciones y con esas columnas. Cargar las 19 filas de §2.3 con la columna "Documentado" tal cual. "Observado" y "Veredicto" van en `pendiente de cuenta`, salvo dos filas de veredicto fijo: "puente UI oficial" (`bloqueado: sin soporte documentado`) y "llamada telefónica" (`no probado: fuera de alcance por decisión del dueño`). "Lat. R4Code" va en `n/a (sin conector, P1)`. Escribir la tabla "Qué bloquea P1/P2" con las reglas de §2.2 punto 5 y el veredicto en `pendiente de cuenta`. Escribir el guion resumido de no más de 15 líneas: una línea por tramo de §4.4 más la preparación, sin comandos con secretos. En el plan, al final del primer párrafo de "### G1 y D1 · Dos ensayos de proxy", agregar: "La decisión de capacidad de Grok Bot vive en [proxy-grok-bot.md](proxy-grok-bot.md)."
- **CA:** CA1, y la estructura de CA3.
- **Verificación:** `test -f docs/r4code/proxy-grok-bot.md && grep -n 'proxy-grok-bot.md' docs/r4code/plan.md && vp run check:changed`.
- **Depende de:** nada.

## T2 · Ensayo con la cuenta real (coordinador: delegate_task a la Mac)

- **Quién:** el coordinador. No es una tarea de implementador.
- **Archivos:** ninguno del repo.
- **Estado que escribe:** en la cuenta del dueño, la rutina G1, la concesión MCP y el proyecto "G1 ensayo Grok Bot", todo creado y deshecho dentro del guion. En GitHub, un comentario con la evidencia en la issue #3.
- **Qué hacer:** `delegate_task` al entorno vinculado "MacBook Air de Ramiro" (macOS arm64), modelo `claude-opus-5-5`, esfuerzo high. Como tarea va el texto de spec técnica §4 entre `----- INICIO DEL GUION -----` y `----- FIN DEL GUION -----`, literal. No se pasan rutas del worktree ni secretos. Esperar el informe con el formato de §4.7. Si vuelve "bloqueado: sin autorización", registrarlo en `07-progreso.md` y dejar la issue en `agent:question`.
- **CA:** CA4–CA19 (evidencia).
- **Verificación:** el informe tiene los cinco bloques de §4.7. `gh issue view 3 --repo ram4-dev/r4code --comments` muestra el comentario. El bloque "Estado final" está todo en "sí" (o "n.a." para el túnel).
- **Depende de:** nada (Q1–Q6 resueltas).
- **Resultado:** no ejecutada más allá de la autorización y el proyecto G1. El dueño cerró G1 con lo documental (03, Q7).

## T3 · Volcar los resultados observados (implementador, acoplada con T1)

- **Archivos:** `docs/r4code/proxy-grok-bot.md`.
- **Estado que escribe:** las columnas observadas, los veredictos, el entorno y los bloqueos.
- **Entrada:** el informe de T2 (texto que pega el coordinador) y spec técnica §2.2. Tras Q7, la entrada son los hechos observados en la Mac sin tocar la cuenta, y cada fila que la documentación no resuelve lleva `bloqueado: requiere pasos del dueño en la app oficial`.
- **Qué hacer:** por cada fila del informe, completar "Observado" (cids y qué se vio), "Veredicto" (revisar el propuesto contra spec funcional CA6–CA17), "Duplicados", "Lat. proveedor" y "Alcance sync". Marcar `sin sincronización completa` donde corresponda (CA3). Completar la sección Entorno (sin email). Resolver cada fila de la tabla de bloqueos con su efecto. Cambiar la línea de estado a `ensayo del <fecha>`. No copiar el registro completo ni las capturas: enlazar el comentario de la issue.
- **CA:** CA2, CA3, CA5–CA13, CA15–CA17.
- **Verificación:** `grep -n 'pendiente de cuenta' docs/r4code/proxy-grok-bot.md` no devuelve filas de la matriz, y `vp run check:changed` pasa.
- **Depende de:** T1, T2.

## T4 · Verificación de cierre (coordinador)

- **Archivos:** ninguno.
- **Estado que escribe:** ninguno. Comprueba.
- **Qué hacer:** pasar el patrón de secretos de CA18 sobre el diff y sobre los comentarios de la issue. Confirmar CA14 (estado final). CA19 queda reemplazado por Q7. Tras Q7, la casilla 4 se cumple con la matriz documental. Las casillas 1–3 quedan sin marcar, con el motivo `bloqueado` de la spec funcional, "Cierre documental (Q7)". Abrir una sola PR con T1 y T3 según el flujo de la fábrica.
- **CA:** CA14, CA18, CA19.
- **Verificación:** `git diff main...HEAD | grep -nE 'automations/webhook/[A-Za-z0-9]|Bearer [A-Za-z0-9._-]{12,}|X-Automation-Key: [A-Za-z0-9._-]{12,}|secret-ref:[0-9a-f]{8}'` no devuelve nada. Lo mismo sobre `gh issue view 3 --repo ram4-dev/r4code --comments`.
- **Depende de:** T3.

---
task: issue-4-d1-dot-proxy
type: design-discussion
repo: ram4-dev/r4code
branch: agent/issue-4-d1-verificar-ida-y-vuelta-e-historial-co-l64c
sha: ccfd9963c
status: resuelto
---

# Design discussion · D1 · Capacidad de dots como proxy

## Summary of change request

D1 es un ensayo, no una entrega de producto. El ticket pedía vincular un dot por un canal admitido, probar ida y vuelta, historial, revocación y llamada, y entregar una matriz de capacidades con veredicto por operación y lo que bloquea a P1 y P2. El dueño decidió cerrar D1 sin ensayo empírico (Q2): se entrega la decisión escrita de capacidad a partir de la documentación pública, con veredicto "no viable como proxy nativo", y P1 sigue solo con Grok Bot si G1 lo prueba.

## Current State

- R4Code no tiene conector a chats externos ni modelo de vínculo con una cuenta remota.
- Para un tercero, dots no tiene API, webhook, MCP entrante ni Apps SDK. Los canales son la UI de ChatGPT, Slack (DM o mención, responde al dueño), texting (beta Pro en EE. UU., Canadá y México, solo el teléfono del dueño) y atajos de iOS o CarPlay que abren la app ([02a](02a-research-dots-docs.md)).
- Slack muestra solo los mensajes de Slack; la memoria del dot es compartida. La voz existe solo dentro de la app oficial.
- Los Terms of Use prohíben "Automatically or programmatically extract data or Output".
- `docs/r4code/plan.md` hace depender P1 de "G1 o D1" y P2 del ensayo del proveedor restante, y su sección "G1 y D1" describe un guion con cuenta para ambos.
- `docs/r4code/plan.md` ya no pasa `vp fmt --check` (tablas sin alinear); tocarlo obliga a formatearlo entero.

## Desired End State

- `docs/r4code/proxy-dots.md` versionado: veredicto global, entorno ("solo documentación pública, consultada el 2026-12-06, sin cuenta"), matriz operación × canal con veredicto y fuente por fila, y qué bloquea a P1 y P2 con la condición para reabrir.
- `docs/r4code/plan.md` deja de ser inexacto: P1 depende solo de G1, P2 queda bloqueado para dots, y la sección "G1 y D1" enlaza la decisión sin repetirla.
- La issue #4 se cierra con esa decisión. Los criterios del ticket que requerían cuenta quedan "no ejecutado por decisión del dueño".

## What we're not doing

- Ningún ensayo con cuenta, workspace de Slack, perfil de navegador ni sesión en la Mac (Q1, Q3 y Q4 quedan sin efecto).
- Ningún código, contrato, test, script versionado ni cambio en `apps/` o `packages/`.
- No se copia la matriz completa de G1 (columnas de observación, latencias, duplicados): sin ensayo serían columnas vacías.
- No se cambia la visión del plan ("Qué debería poder hacer Ramiro" menciona dots): es una decisión de producto del dueño.

## Proposed End State Architecture

### Forma de los datos

El resultado cruza un límite: D1 lo produce; P1, P2 y la comparación con G1 lo consumen. Se consideraron dos formas.

**A · Veredicto en el plan.** Se agrega a `plan.md` una subsección con la matriz y las reglas de bloqueo. Un solo archivo, pero el plan pasa a tener dos dueños de la misma información (la tabla de etapas y la matriz) y crece con detalle que deriva, contra AGENTS.md.

**B · Documento de capacidad + enlace (elegida).**

```
proxy-dots.md
  Veredicto global   "no viable como proxy nativo" + por qué (2 frases)
  Entorno            fuentes públicas, fecha, sin cuenta, sin ensayo por decisión del dueño
  Matriz             Fila { operación, canal, veredicto, fuente (URL + cita | "sin documentación") }
                     veredicto = soportado | parcial | no soportado | bloqueado: <motivo> | no probado: <motivo>
  Bloqueos           P1 | P2 → efecto, y condición para reabrir D1
plan.md              solo dependencias (filas P1, P2, D1) + una frase con enlace en "G1 y D1"
```

B deja un dueño por estado: la fila es dueña de la capacidad, el plan es dueño de las dependencias. P1 y P2 leen un veredicto por operación sin conocer las fuentes. El vocabulario de veredictos es el de G1, así P2 compara filas; se omiten las columnas de observación.

## Decisiones tomadas

1. **Sin ensayo empírico.** Respuesta del dueño a Q2. Las operaciones que solo un ensayo podía decidir quedan "no probado: cerrado por decisión del dueño".
2. **Ubicación `docs/r4code/proxy-dots.md`.** El plan exige "una decisión escrita de capacidad" por prototipo y es una decisión que condiciona P1 y P2, no una nota de investigación. Ningún enlace al documento de G1, que aún no está en `main`.
3. **Veredictos solo con fuente verificable.** Cada fila cita una frase textual de una página pública, o dice "sin documentación" con el alcance de la búsqueda. Prototipo: `curl` + `grep -F` (normalizando apóstrofos) encontró las 15 citas de la matriz en sus URLs el 2026-12-06; se usa como verificación.
4. **Slack se registra como canal documentado no probado, no como soportado.** El dueño aceptó cerrar aunque la ida y vuelta de texto por Slack era probable. Aun funcionando, sería "sin sincronización completa" según la documentación.
5. **Puente con la UI oficial: "bloqueado: los términos prohíben la extracción programática".** No se valida en este issue.
6. **El plan se formatea entero al tocarlo.** Prototipo: `vp fmt` sobre una copia de `plan.md` cambia 33 líneas, todas alineación de tablas. `check:changed` lo exige. G1 producirá el mismo formateo, así que las líneas de tabla coinciden al mergear.
7. **La frase de D1 en el plan va en un párrafo propio debajo de los puntos de "G1 y D1"**, no en el primer párrafo que edita G1, para no chocar al mergear.
8. **Una sola spec (`05-spec.md`).** El alcance son dos archivos de documentación.

## Design Questions

Ninguna abierta.

## Resolved Design Questions

- **Q2 · Hasta dónde se automatiza la lectura.** Elegida: cerrar como "no viable con dot", sin ensayo. Motivo del dueño: "Si no vamos a poder dejemoslo y cerremos este issue diciendo que no podemos hacerlo con dot"; al explicarle que Slack probablemente daría ida y vuelta de texto pero voz e historial completo están bloqueados por el proveedor, eligió "Cerrar: no viable con dot". Consecuencia: se entrega la matriz documentada; P1 sigue solo con Grok Bot si G1 lo prueba; P2 queda bloqueado para dots.
- **Q1 · Cuenta y dot.** Elegida: "Mi cuenta y mi dot". Motivo: el dueño autorizaba su cuenta. Consecuencia: sin efecto por Q2; no se usó ninguna cuenta.
- **Q3 · Canal y workspace.** Elegida: "Un workspace mío existente". Consecuencia: sin efecto por Q2; no se instaló nada en Slack.
- **Q4 · Quién ejecuta.** Elegida: "Sesión T3 en tu Mac, con vos". Consecuencia: sin efecto por Q2; no se delegó ninguna sesión.

## Patterns to follow

- Vocabulario de veredictos de G1 (`soportado | parcial | no soportado | bloqueado: <motivo> | no probado: <motivo>`), rama `agent/issue-3-g1-…-7lpu`, spec técnica §2.2.
- Regla del plan "Para P1 alcanza con un ensayo de proveedor viable" (`docs/r4code/plan.md`, Seguimiento en GitHub): sigue vigente sin cambios.

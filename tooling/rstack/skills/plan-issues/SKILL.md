---
name: plan-issues
description: Dimensiona un problema o feature nueva y decide si se hace en esta sesión o se parte en issues de GitHub que resuelven agentes con la skill issue-worker. Decide cuántos issues según quién es dueño de cada estado, con el contrato compartido como código. Usar al identificar un bug o feature para implementar, o cuando el usuario dice "armá los issues", "planificá esto" o "mandalo a los agentes".
---

# Dimensionar y repartir

Adaptado de pstack de poteto (`cursor/plugins/pstack`, MIT): el playbook Multi-phase plan y el checkpoint de paralelismo del playbook Feature de `poteto-mode`. La versión completa, con un plan por PR en vez de issues, es `skills/poteto-mode/playbooks/multi-phase-plan.md` de pstack (instalado como dependencia, en `~/.claude/plugins/cache/cursor-plugins/pstack/<versión>/`): leelo si hace falta. Las skills de pstack no se cargan con la tool `Skill`; el usuario las corre como `/pstack:poteto-mode`. Atribución en `NOTICE.md` del plugin.

Leé el perfil del repo como indica [`../issue-worker/perfil.md`](../issue-worker/perfil.md). De ahí salen los labels, la complejidad y las áreas de riesgo alto. Sin perfil, los issues se crean sin labels de agente y lo decís en el informe: nadie los va a tomar solo.

## 1. Entender

Mirá el código lo justo para saber qué módulos toca y **quién es dueño de cada estado que cambia**: el módulo que lo escribe (CodeGraph primero, si el repo tiene `.codegraph/`). No diseñes la implementación: eso lo hace cada worker. Buscá duplicados con `gh issue list --state all --search "<palabras>"` y `gh pr list`.

Si una duda se resuelve corriendo algo en pocos minutos (si el bug ya pasa en la rama principal, qué devuelve una API), corrélo antes de partir. Al usuario preguntale solo decisiones de producto que ninguna prueba resuelve.

## 2. Decidir

**En esta sesión** si se cumple todo: un solo módulo, unos 5 archivos o menos, sin migración, sin tocar las áreas de `riesgo alto` del perfil, y sin decisiones de diseño abiertas.

Para hacerlo en la sesión, seguí el playbook que corresponda de `poteto-mode` en pstack (`playbooks/feature.md` o `playbooks/bug-fix.md`): leelo del archivo.

**Issues** en cualquier otro caso. Decí en una línea qué elegiste y por qué, y seguí. Preguntá solo si cambia el alcance de lo pedido. Si el usuario ya eligió, respetalo.

## 3. Partir

**Un cambio acoplado tiene un solo dueño.** Si dos partes escriben el mismo estado, o una no se puede probar sin la otra, van en el mismo issue aunque toquen muchos archivos. Partí solo por costuras: partes con dueños distintos que se mergean y se prueban solas, cada una con su propia evidencia.

Antes de crear, escribí estos cuatro puntos. Van en el informe. Si uno no aplica, dejalo con `n/a: <motivo>`:

1. **Lo que bloquea.** El contrato o la base que las demás partes necesitan.
2. **Trabajo independiente.** Qué partes no comparten archivos ni estado.
3. **Estado compartido.** Para cada estado que tocan dos partes, quién es el dueño. Un solo issue lo escribe; los demás usan su API o publican un hecho que el dueño procesa. Un mismo estado nunca se reparte entre issues.
4. **La partición más chica.** Si un solo issue es lo mejor, decí por qué. Es el caso normal.

### Contrato primero, como código

Si dos issues dependen de una interfaz común, el contrato es un issue previo que entrega **código**, no un documento: tipos, firmas y tests que fijan sus reglas. Los demás quedan bloqueados por ese issue con la relación nativa de GitHub (*blocked by*) y arrancan cuando se cierra como completado. Sus criterios de aceptación exigen:

- estados como uniones de tipos, nunca un `string` suelto ni booleanos combinados;
- los errores y los casos en que no hace nada, como parte del valor de retorno;
- un `requestId` en toda operación que se pueda reintentar;
- ningún `any` ni `TODO` en la interfaz.

Si el contrato es tan chico que separarlo cuesta más de lo que ahorra, todo va en un issue.

### Orden

- Lo más incierto primero: si un supuesto puede tirar abajo el plan, el issue que lo prueba va antes.
- Sacar antes de agregar: si borrar o simplificar destraba al resto, va en un issue previo.
- Una API nueva migra a quienes la llaman y borra la vieja en el mismo issue. No partas "agregar" y "quitar lo viejo": entre medio queda código de compatibilidad.

### Límites

- Dos issues que corren a la vez no editan los mismos archivos.
- Como máximo una migración entre los issues que corran en paralelo: los números chocan.
- Preferí pocos issues: cada uno paga su propio review adversarial y su verificación.

Si el perfil define `complejidad`, elegí el label con su tabla.

## 4. Crear

Creá primero los que no dependen de nadie, para tener sus números. El cuerpo va en un archivo temporal:

```markdown
## Problema
Qué pasa hoy y a quién le afecta. Con evidencia.

## Resultado esperado
Comportamiento observable. Sin dictar la implementación.

## Criterios de aceptación
- [ ] ...

## Módulos y estado
Rutas que le pertenecen a este issue y el estado del que es dueño. Lo que no debe tocar porque es de otro, y qué API o contrato usa para pedirle cambios.

## Contexto
Enlaces, archivo:línea, decisiones que el usuario ya tomó.
```

Las dependencias no van en el cuerpo: se cargan como relación nativa de GitHub, que es lo que lee el dispatcher y lo que muestra la interfaz.

1. `gh issue create --title "..." --body-file <archivo>`, más `--label` con la complejidad. Todavía sin el label de listo.
2. Por cada dependencia, la relación *blocked by* (`issue_id` es el id interno del issue que bloquea, no su número):

   ```sh
   gh api -X POST repos/<owner>/<repo>/issues/<N>/dependencies/blocked_by \
     -F issue_id=$(gh api repos/<owner>/<repo>/issues/<bloqueante> -q .id)
   ```

   Para un issue de otro repo, usá el id de ese issue: la relación cruza repos.
3. Verificá que quedaron todas: `gh api repos/<owner>/<repo>/issues/<N>/dependencies/blocked_by -q '.[].number'`.
4. Recién entonces el label de listo del perfil, si lo define. Al revés, el dispatcher podría arrancar un issue antes de que exista su bloqueo.

**Si el repo es público** (`gh repo view --json visibility`): nada de secretos, datos de usuarios, IPs ni detalles explotables de una vulnerabilidad abierta. Un problema de seguridad explotable se resuelve en la sesión, no en un issue.

El label de listo puede arrancar el trabajo enseguida. No lo pongas si el usuario solo quería ver el plan.

## 5. Informar

Tabla con número enlazado, complejidad y dependencias, leídas de GitHub (no de tu plan). Debajo, los cuatro puntos del paso 3 y, con más de dos issues, el grafo de dependencias. Si los resuelven agentes, aclarale al usuario dónde le van a llegar las preguntas de producto (en T3 Code, el thread de cada issue, con el label de pregunta) y que cada PR llega con el veredicto de un review adversarial con Opus.

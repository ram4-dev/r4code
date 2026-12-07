# Issues de R4Code en OVH

## Perfil rstack

| Clave | Valor |
|---|---|
| dueño | `ram4-dev` en `ram4-dev/r4code`. Rama base `main`. |
| labels | `agent:ready`, `agent:running`, `agent:question`, `agent:review`, `agent:failed`. Para tomar una issue se requiere un único label de complejidad y todos sus bloqueos completados. |
| complejidad | `complexity:low` y `complexity:medium` usan Claude `claude-sonnet-5-5`. `complexity:high` y revisión independiente usan Claude `claude-opus-5-5`. En los tres casos esfuerzo `high`. |
| preparar | En el shell de trabajo de OVH agregar `$HOME/.local/share/r4code-toolchain/node_modules/.bin` al comienzo del PATH. Usar las versiones de Node y pnpm fijadas en package.json. Esperar el setup del worktree según AGENTS.md. Para instalación manual: `pnpm install --frozen-lockfile`. |
| verificar | `pnpm exec vp run check:changed`, pruebas unitarias e integración afectadas, build del paquete y E2E por la entrada desplegable. Elegir el escenario y cliente de AGENTS.md según la issue. Usar estado de prueba aislado con `T3CODE_DEV_SEED=0`. |
| UI | Evidencia en el cliente real. Las pruebas de micrófono, notch, suspensión física y cuentas externas pendientes se identifican por separado. |
| probar la PR | Indicar SHA, criterio, comando y resultado para que el dueño pueda repetirlo. |
| merge | Aceptación y merge manuales por ram4-dev. El worker abre la PR desde su rama después del PASS del verificador de rstack sobre el SHA final y pasa la issue a `agent:review`. |
| checks a ignorar | Ninguno. |
| prohibido | Pushear a upstream o main desde el worker, desplegar, publicar credenciales o transcripciones privadas, ejecutar un cambio de producción y consumir cuentas personales sin autorización para el ensayo. |
| riesgo alto | Identidad, permisos, conectores, tokens, audio y migraciones. |

La factory toma hasta tres issues a la vez para este repositorio. GitHub decide los bloqueos obligatorios. Para P1, P2 y R1 el dueño aplica `agent:ready` cuando se resuelve la condición de proveedor o se fija el alcance del release en el [plan](r4code/plan.md).

La factory despacha con la skill `rstack:issue-worker` del plugin rstack para Claude Code y las skills de pstack ya instaladas. La [skill local de Codex](../.agents/skills/rstack-issue-worker/SKILL.md) queda como alternativa si se vuelve a despachar con Codex. Para pausar la toma de una issue pendiente, quitar `agent:ready`. Para detener un turno en curso, operar sobre su thread en T3.

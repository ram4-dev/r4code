# Issues de R4Code en OVH

## Perfil rstack

| Clave | Valor |
|---|---|
| dueño | `ram4-dev` en `ram4-dev/r4code`. Rama base `main`. |
| labels | `agent:ready`, `agent:running`, `agent:question`, `agent:review`, `agent:failed`. Para tomar una issue se requiere un único label de complejidad y todos sus bloqueos completados. |
| complejidad | `complexity:low` y `complexity:medium` usan Codex gpt-6.2-sol. `complexity:high` y revisión independiente usan Codex gpt-6.2-astra. En los tres casos `reasoningEffort=high`. |
| preparar | En el shell de trabajo de OVH agregar `$HOME/.local/share/r4code-toolchain/node_modules/.bin` al comienzo del PATH. Usar las versiones de Node y pnpm fijadas en package.json. Esperar el setup del worktree según AGENTS.md. Para instalación manual: `pnpm install --frozen-lockfile`. |
| verificar | `pnpm exec vp run check:changed`, pruebas unitarias e integración afectadas, build del paquete y E2E por la entrada desplegable. Elegir el escenario y cliente de AGENTS.md según la issue. Usar estado de prueba aislado con `T3CODE_DEV_SEED=0`. |
| UI | Evidencia en el cliente real. Las pruebas de micrófono, notch, suspensión física y cuentas externas pendientes se identifican por separado. |
| probar la PR | Indicar SHA, criterio, comando y resultado para que el dueño pueda repetirlo. |
| merge | Aceptación y merge manuales por ram4-dev. En este perfil el worker puede subir su rama de issue y solicitar revisión al dueño. El plugin rstack original registra el PASS con hooks de Claude. Mientras falte un gate equivalente para Codex, dejar la rama revisada con su SHA, enlazarla en la issue y pedir al dueño la apertura de PR mediante agent:question. |
| checks a ignorar | Ninguno. |
| prohibido | Pushear a upstream o main desde el worker, desplegar, publicar credenciales o transcripciones privadas, ejecutar un cambio de producción y consumir cuentas personales sin autorización para el ensayo. |
| riesgo alto | Identidad, permisos, conectores, tokens, audio y migraciones. |

La factory toma una issue por vez para este repositorio. GitHub decide los bloqueos obligatorios. Para P1, P2 y R1 el dueño aplica `agent:ready` cuando se resuelve la condición de proveedor o se fija el alcance del release en el [plan](r4code/plan.md).

La [skill local de Codex](../.agents/skills/rstack-issue-worker/SKILL.md) usa la [versión de rstack del proyecto](https://github.com/ram4-dev/pstack/tree/cfe7e1b6130c680b41867eedf64eb6e44c6ac67d/rstack) y las skills de pstack ya instaladas. Para pausar la toma de una issue pendiente, quitar `agent:ready`. Para detener un turno en curso, operar sobre su thread en T3.

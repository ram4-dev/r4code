# Manifiesto del release

[`release-manifest.json`](release-manifest.json) registra lo que R1 tiene que dejar escrito de cada
release: el SHA validado, la versión del servidor, el protocolo y la migración que introduce, las
capacidades incluidas con su issue y su PR, el último cliente compatible y la evidencia del recorrido y de
la medición. Es el archivo que se lee antes de actualizar un despliegue y el que decide si un cliente
viejo puede conectarse.

## Campos

| Campo                          | Qué fija                                                                                                                         |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `sha`                          | El commit sobre el que pasaron el recorrido y la medición. Tiene que ser ancestro del HEAD que se publica.                       |
| `serverVersion`                | La versión de `apps/server`, que es la que reporta `r4code --version` y la que busca el auto-update.                             |
| `orchestrationProtocolVersion` | El protocolo que el servidor acepta al conectar. Un cliente con otro valor se rechaza con `orchestration_protocol_incompatible`. |
| `databaseMigration`            | La última migración aplicada por este build. Una base más nueva no sirve para volver atrás: se restaura el backup.               |
| `capabilities`                 | Issue, PR y SHA de cada entrega incluida en el release.                                                                          |
| `lastCompatibleClient`         | La versión de cliente más vieja que sigue funcionando contra este servidor, y por qué.                                           |
| `evidence`                     | Los scripts que prueban el release y la página de operación que se sigue para migrar, restaurar, revocar y volver atrás.         |

## Comprobarlo

```sh
node scripts/release-manifest.ts            # valida el archivo contra este checkout
node scripts/release-manifest.ts --json     # lo imprime
```

La comprobación falla si el `sha` no está en el historial, si la versión, el protocolo o la migración ya no
coinciden con el código, si falta alguna capacidad de entrega de la tabla de etapas de
[plan.md](plan.md) (todas menos las filas de investigación V1, G1, D1, P1, P2 y R1), si una capacidad tiene
un SHA que no es ancestro del HEAD o si la evidencia apunta a un archivo que no existe. Corre en el commit
que se publica, después de actualizar el archivo con el SHA que pasó el recorrido.

El procedimiento completo de release, con la medición contra trunk y el recorrido por la entrada
desplegable, está en [Operación de release](../operations/06_release-operations.md#release-checklist).

# F1 · Instalar R4Code junto a T3 con datos y actualizaciones independientes

## Resultado esperado

La CLI y el escritorio resuelven un directorio de usuario y un canal de updates propios. Sólo el dueño del entorno puede administrar su instalación.

## Dependencias

Puede empezar desde el fork auditado.

## Módulos de partida

`apps/desktop`, `apps/server`, `packaging`.

## Aceptación y evidencia

- [ ] Revisar branding, identificadores, canal de releases, rutas de datos/secretos y migraciones en desktop, servidor, packaging y CLI. Conservar MIT y avisos de terceros. Decidir por separado dominio, relay, firma y distribución móvil.
- [ ] Instalar ambas variantes en un usuario de prueba. Crear un proyecto con cada una y comprobar destino de datos, actualización y desinstalación. Medir arranque en frío de cada variante.
- [ ] Adjuntar el recorrido real, los checks de los módulos afectados y la medición. Para cambios de interacción, registrar la revisión de la UI antes del merge.

[Diseño aprobado de R4Code](https://github.com/ram4-dev/r4code/blob/main/docs/r4code/plan.md)

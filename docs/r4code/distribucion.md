# Distribución de R4Code

R4Code se instala en la misma máquina y con el mismo usuario que T3 Code, sin compartir con T3 datos, actualizador, servicio ni comandos. La identidad sale de un único módulo, [`packages/shared/src/distribution.ts`](../../packages/shared/src/distribution.ts). Este documento cuenta lo que el código no muestra: dónde quedan las cosas en el disco, cómo se instala y se quita, y por qué se decidió así.

## Identidad

| Qué                                          | T3 Code                                        | R4Code                                                 |
| -------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------ |
| appId, bundle id y GUID de NSIS              | `com.t3tools.t3code`                           | `io.github.ram4dev.r4code`                             |
| Nombre de la app                             | `T3 Code (Beta)`                               | `R4Code (Beta)`                                        |
| Paquete (deb, carpeta NSIS, caché de update) | `t3code`                                       | `r4code`                                               |
| Ejecutable Linux y artefactos                | `t3code`, `T3-Code-…`                          | `r4code`, `R4Code-…`                                   |
| Entrada `.desktop`, WM class y AUMID         | `com.t3tools.T3Code`, `com.t3tools.t3code`     | `io.github.ram4dev.R4Code`, `io.github.ram4dev.r4code` |
| Perfil de Electron                           | `t3code-v2` (y perfiles legados)               | `r4code`, sin legados                                  |
| Home de datos                                | `~/.t3` (`T3CODE_HOME`)                        | `~/.r4code` (`R4CODE_HOME`)                            |
| Protocolo                                    | `t3code://`, `t3code-dev://`                   | `r4code://`, `r4code-dev://`                           |
| Comando                                      | `t3`                                           | `r4code`                                               |
| Servicio                                     | `t3code.service`, `com.t3tools.t3code.service` | `r4code.service`, `io.github.ram4dev.r4code.service`   |
| Releases                                     | `pingdotgg/t3code`, paquete npm `t3`           | `ram4-dev/r4code`, sin npm                             |
| Telemetría                                   | `ingest.t3.codes`                              | ninguna                                                |

Se quedan como en T3 a propósito: el resto de las variables `T3CODE_*` (puerto, modo, LAN, canal, versión del instalador), los paquetes `@t3tools/*`, el binario interno `t3` dentro de `~/.r4code/runtime`, los puertos y la prosa "T3 Code" de los catálogos traducidos. Ninguno choca con la instalación de T3.

## Datos

- **Estado del servidor:** `~/.r4code/userdata`, o `$R4CODE_HOME/userdata`. Ahí están la base (`statev2.sqlite`), `secrets/`, `settings.json` y `logs/`. R4Code nunca lee `T3CODE_HOME` ni `~/.t3`, y arranca vacío: no importa proyectos de T3.
- **CLI:** el shim del escritorio en `~/.r4code/bin/r4code`, las versiones instaladas en `~/.r4code/runtime` y el launcher en `~/.local/bin/r4code`.
- **Perfil de Electron:** `<appData>/r4code`. Es `~/Library/Application Support/r4code` en macOS, `~/.config/r4code` en Linux y `%APPDATA%\r4code` en Windows.
- **Caché del actualizador:** `r4code-updater`, en `~/Library/Caches`, `~/.cache` o `%LOCALAPPDATA%`.

## Instalar

Hasta R1 no hay releases publicadas en `ram4-dev/r4code`: los artefactos salen de `node scripts/build-desktop-artifact.ts` y del archivo de la CLI.

### macOS

Abrí el `.dmg` y arrastrá `R4Code (Beta).app` a Aplicaciones. El build tiene firma ad hoc, así que Gatekeeper bloquea el primer arranque si el `.app` vino descargado. Para abrirlo, andá a Ajustes del Sistema › Privacidad y seguridad › Abrir igual, o corré `xattr -dr com.apple.quarantine "/Applications/R4Code (Beta).app"`. macOS vuelve a pedir los permisos (micrófono, pantalla, accesibilidad…) con cada build nuevo.

### Linux

Con el AppImage, marcalo como ejecutable y abrilo. En el primer arranque registra su entrada `.desktop` y el protocolo `r4code://`. El `.deb` instala el paquete `r4code` y no reemplaza al `t3code` de T3.

### Windows

El instalador NSIS no tiene certificado, así que SmartScreen avisa: Más información › Ejecutar de todas formas. Se instala en una carpeta `r4code` propia.

### CLI

Desde el escritorio, en Settings › CLI, "Agregar al PATH" crea `~/.local/bin/r4code`. Sin escritorio, usá `scripts/install.sh` en macOS y Linux o `scripts/install.ps1` en Windows. El instalador baja de `ram4-dev/r4code` y deja intacto un `t3` que ya esté en el PATH. Para probar con un mirror local, usá `T3CODE_RELEASE_BASE_URL`.

### Servicio

`r4code service install` deja el servidor corriendo como servicio del usuario: una unidad systemd en Linux, un LaunchAgent en macOS y una tarea programada en Windows. Convive con el servicio de T3. Se niega a correr con `sudo` como root.

## Actualizar

- **Escritorio en Linux (AppImage) y Windows:** se actualiza solo desde las releases de `ram4-dev/r4code`.
- **Escritorio en macOS:** es manual. "Buscar actualizaciones" avisa que hay una versión nueva. "Descargar" abre la página de esa release y explica qué hacer: bajar el `.dmg` y reemplazar el `.app`. Los datos siguen en `~/.r4code`. Desde otro dispositivo no se ofrece actualizar el escritorio de la Mac.
- **CLI:** `r4code update [versión]`. Las versiones conviven en `~/.r4code/runtime/versions`.
- Mientras `ram4-dev/r4code` no tenga releases, buscar actualizaciones termina en el error de búsqueda de siempre, con reintento.

## Desinstalar

Primero, `r4code uninstall --yes` quita el servicio, el launcher y `~/.r4code/runtime`, y conserva `~/.r4code/userdata`. Después cerrá R4Code y borrá la app y las rutas de tu plataforma. Ninguna es de T3.

### macOS

- `/Applications/R4Code (Beta).app`
- `~/.r4code`
- `~/Library/Application Support/r4code`
- `~/Library/Caches/r4code-updater`
- `~/Library/Caches/io.github.ram4dev.r4code*`
- `~/Library/Preferences/io.github.ram4dev.r4code.plist`
- `~/Library/Saved Application State/io.github.ram4dev.r4code.savedState`
- `~/Library/HTTPStorages/io.github.ram4dev.r4code*`
- `~/Library/LaunchAgents/io.github.ram4dev.r4code.service.plist`, si quedó (`r4code uninstall` lo quita junto con el servicio)
- `~/.local/bin/r4code` o `~/bin/r4code`, si "Agregar al PATH" lo creó como link a `~/.r4code/bin/r4code`
- La línea `# Added by R4Code` y la siguiente en `~/.zshrc` (o `$ZDOTDIR/.zshrc`) o en `~/.config/fish/config.fish`

### Linux

Si corriste `r4code service protect`, deshacelo con `r4code service protect --undo` antes de `r4code uninstall`.

- El AppImage, o `sudo apt remove r4code` si instalaste el `.deb`
- `~/.local/share/applications/io.github.ram4dev.R4Code*.desktop`
- `~/.local/share/io.github.ram4dev.R4Code`
- `~/.local/share/icons/io.github.ram4dev.R4Code.desktop.png`
- `~/.local/share/icons/hicolor/256x256/apps/io.github.ram4dev.R4Code.png` y `io.github.ram4dev.r4code.png`, en la misma carpeta
- `~/.local/bin/r4code` o `~/bin/r4code`, si "Agregar al PATH" lo creó como link a `~/.r4code/bin/r4code`
- La línea `# Added by R4Code` y la siguiente en `~/.bashrc`, `~/.zshrc` o `~/.config/fish/config.fish`
- `~/.config/r4code`
- `~/.cache/r4code-updater`
- `~/.r4code`

Con `XDG_DATA_HOME`, `XDG_CONFIG_HOME` o `XDG_CACHE_HOME` definidas, esas rutas quedan bajo esas carpetas. Para que `r4code://` deje de abrir R4Code, borrá su asociación de `~/.config/mimeapps.list` y refrescá el caché de entradas:

```sh
sed -i '/^x-scheme-handler\/r4code=/d' ~/.config/mimeapps.list
update-desktop-database ~/.local/share/applications
```

### Windows

- El desinstalador de R4Code (Configuración › Aplicaciones)
- `%APPDATA%\r4code`
- `%LOCALAPPDATA%\r4code-updater`
- `%USERPROFILE%\.r4code`

## Residuales

Estas colisiones con T3 quedan aceptadas en F1. Ninguna toca datos, actualizador ni desinstalación:

- El helper de captura de Linux (`$XDG_DATA_HOME/t3code`, D-Bus `com.t3tools.*`), el helper SSH `~/.t3/device` en hosts remotos, la caché de compilación V8 `<cache>/t3code` y el prefijo de socket `t3code-<uid>`.
- El directorio `<appData>/t3code-backend-recovery`, compartido pero con registros separados por instalación.
- El localStorage del navegador, por origen, si dos servidores intercambian puertos entre reinicios.
- Las políticas gestionadas usan las claves de T3: si un administrador define una política de T3, R4Code también la aplica.
- **Comandos `t3 …` en la UI.** Algunos textos traducidos sugieren `t3 service …` o `t3 update`. En R4Code leelos como `r4code …`: el `t3` de esa máquina es el de T3 y actúa sobre la otra instalación. Los mensajes en inglés de la CLI de R4Code ya dicen `r4code`.

## Decisiones

R4Code es un fork del código MIT de T3 Tools Inc. y desde 2026-12-15 se distribuye bajo GPL-3.0 (ver [licencia.md](licencia.md)). `LICENSE` (GPL-3.0) viaja en cada artefacto (escritorio, `.deb` y archivo de la CLI) y el aviso MIT original de t3code (`LICENSES/MIT-t3code.txt`) viaja en los avisos de terceros, igual que ellos. La licencia cubre el código, no la marca: por eso [TRADEMARK.md](../../TRADEMARK.md) pide un nombre, un ícono y un wordmark propios, con la atribución que muestra el About.

### Q1 · Marca

Ahora cambian las superficies de identidad: nombre de la app, About con la atribución, instalador, ícono, favicon, manifest, wordmark, links de descarga y la CLI. La prosa "T3 Code" de los catálogos traducidos queda igual. Motivo: con eso se cumple TRADEMARK en lo que identifica al producto, con el menor diff contra upstream. Se revisa en R1, con un post-proceso de bundle que no toca catálogos.

### Q2 · Administración

El dueño es el usuario del SO del host, más las sesiones a las que él delega `environment:maintain` (actualizar el servidor y el escritorio, señalar procesos) o `access:write` (crear y revocar pairings). Los comandos de instalación los corre ese usuario y se niegan bajo `sudo` como root. El pairing por defecto no cambia. Motivo: la frontera real ya es el usuario del SO, porque una terminal equivale a ejecutar como él. Se revisa en A1, cuando haya roles.

### Q3 · Telemetría

Está apagada y sin destino. Para enviarla a un PostHog propio, definí `T3CODE_TELEMETRY_HOST` y `T3CODE_TELEMETRY_KEY`. Motivo: no mandar datos de usuarios de R4Code a T3 Tools sin acuerdo. Se revisa cuando haya un destino propio.

### Q4 · Dominio

No hay dominio. Los IDs usan `io.github.ram4dev.r4code`, y las descargas y los instaladores salen de GitHub. Motivo: son IDs válidos y estables sin costo. Se revisa antes del primer release público, porque después cambiar el appId convierte la app en otra para macOS y Windows (se pierden los permisos y cambia el GUID de NSIS).

### Q4 · Relay

No hay relay ni Clerk: T3 Connect queda apagado y los builds salen sin `T3CODE_RELAY_URL` ni `CLERK_*`. El acceso remoto va por LAN o Tailscale. Motivo: un relay propio implica costo, operación y superficie de seguridad nuevos, y lo que pide H1 ya funciona por Tailscale. Se revisa antes del primer release público.

### Q5 · Firma y publicación

No se firma: los builds de macOS son ad hoc y los de Windows no tienen certificado. En consecuencia, macOS no instala updates solo y vuelve a pedir los permisos con cada build. La publicación de releases propias queda para R1. Motivo: lo eligió el dueño, para no pagar ni operar certificados mientras R4Code no tenga distribución pública. Se revisa en R1.

### Q6 · Móvil

No hay app móvil propia. La app de T3 se conecta al servidor de R4Code por LAN o Tailscale con `r4code pair`, mientras el protocolo siga siendo compatible. Motivo: evitar cuentas de stores y mantener dos clientes móviles sin necesidad. Se revisa cuando una entrega necesite cambios en móvil.

### Q7 · Prueba

El recorrido real se hace en la Mac de Ramiro, en su cuenta y junto al T3 real, con snapshots de `~/.t3`, `~/Library/Application Support` y `~/Library/LaunchAgents` antes y después. En Linux, las pruebas automatizadas corren en sandboxes `bwrap` con un HOME falso, sin tocar `~/.t3` ni `t3code.service`. Motivo: probar donde se va a usar, sin poner en riesgo la instalación de T3 que está en uso. El servicio systemd y el `.deb` reales se revisan en R1.

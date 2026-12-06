---
task: issue-1-instalacion-paralela
type: spec-funcional
base: 03-design-discussion-instalacion.md (Resolved Design Questions Q1–Q7, D1–D29)
---

# Spec funcional · F1 instalación paralela de R4Code junto a T3

Comportamiento observable. "T3" es una instalación de T3 Code compilada desde `a8860fa47` o la oficial; "R4Code" es un build de esta rama. `<appData>` es `~/Library/Application Support` (macOS), `~/.config` o `$XDG_CONFIG_HOME` (Linux) y `%APPDATA%` (Windows).

## Identidad y convivencia del escritorio

**CA-1 · Abrir las dos apps a la vez.**
Dado T3 instalado y abierto,
cuando instalo R4Code (macOS: `/Applications/R4Code (Beta).app`; Linux: AppImage `R4Code-x86_64.AppImage`) y lo abro,
entonces R4Code abre su propia ventana sin enfocar a T3, el dock o la barra muestra dos íconos distintos (R4 y T3), cada app sirve su backend en un puerto propio, y T3 sigue abierto con el mismo PID.

**CA-2 · Proyectos y datos separados.**
Dado T3 y R4Code abiertos,
cuando creo el proyecto "R4-PROJ" en R4Code y "T3-PROJ" en T3,
entonces "R4-PROJ" se guarda solo en `~/.r4code/userdata/statev2.sqlite` y "T3-PROJ" solo en `~/.t3/userdata/statev2.sqlite`, ninguna app lista el proyecto de la otra, el perfil de Chromium de R4Code es `<appData>/r4code` (el de T3 sigue siendo `<appData>/t3code-v2`), y ningún proceso de R4Code abre archivos bajo `~/.t3`.

**CA-3 · Arranque vacío, sin importar nada de T3.**
Dado un usuario con T3 en uso (perfil `t3code-v2` o `T3 Code (Alpha)`, `~/.t3/userdata/state.sqlite` y `statev2.sqlite`),
cuando abro R4Code por primera vez,
entonces arranca sin proyectos, no copia el perfil, el `Local State` ni el localStorage de T3, y crea `~/.r4code/userdata` desde cero. No hay migraciones de esquema nuevas: volver a un build anterior de R4Code abre los mismos datos.

**CA-4 · Las variables de una variante no redirigen a la otra.**
Dado un entorno heredado de T3 con `T3CODE_HOME=~/.t3`, `T3_BOOT_SERVICE_UNIT` y `T3_SERVICE_LAUNCHER_CONTEXT` (por ejemplo, una terminal o un agente de T3),
cuando arranco el escritorio R4Code o `r4code` desde ahí,
entonces R4Code usa `~/.r4code` (o `R4CODE_HOME` si está definida) e ignora las tres variables de T3.
Y dado un proceso hijo de R4Code (backend, proveedor, shim), recibe `R4CODE_HOME` y no `T3CODE_HOME`. Las terminales de R4Code no exponen variables `R4CODE_*` ni `T3CODE_*`.

**CA-5 · Identificadores de paquete propios.**
Dado un build de R4Code para macOS, Linux o Windows,
cuando inspecciono la configuración de empaquetado,
entonces usa appId/bundle id `io.github.ram4dev.r4code`, productName `R4Code (Beta)`, ejecutable Linux `r4code`, paquete deb `r4code`, `.desktop` y StartupWMClass `io.github.ram4dev.R4Code`, metainfo `io.github.ram4dev.r4code.metainfo.xml`, AUMID `io.github.ram4dev.r4code`, carpeta NSIS y caché del actualizador `r4code` / `r4code-updater`, y procesos NSIS `R4Code (Beta)`. Ningún campo de identidad de R4Code coincide con el de T3.

**CA-6 · Protocolo propio.**
Dado R4Code instalado junto a T3,
cuando R4Code registra sus esquemas URL,
entonces registra `r4code://` y `r4code-dev://` y no `t3code://`. En Linux, `xdg-mime query default x-scheme-handler/t3code` sigue devolviendo la entrada de T3, y `x-scheme-handler/r4code` devuelve `io.github.ram4dev.R4Code.desktop`. En macOS, el `Info.plist` del `.app` declara `r4code`, `r4code-dev`, `http` y `https`. El handoff de auth de Codex de R4Code vuelve por `r4code://auth/codex`.

**CA-7 · Marca visible (Q1 A).**
Dado R4Code abierto,
cuando miro el nombre de la app (menú de macOS, título, About), el ícono (dock, `.desktop`, favicon), el manifest web, el wordmark y el ícono de la UI,
entonces dicen "R4Code" y muestran la marca R4. El About muestra "R4Code (Beta)", la versión y el aviso "Unofficial fork of T3 Code by T3 Tools Inc. Not affiliated with or endorsed by T3 Tools. MIT License.". El link de descarga de la web y el de la pantalla de recuperación llevan a `https://github.com/ram4-dev/r4code/releases`. Los diálogos de permisos de macOS (micrófono, cámara, pantalla…) nombran a "R4Code".
Fuera de alcance: la prosa "T3 Code" dentro de los catálogos traducidos sigue igual hasta R1.

**CA-8 · Licencia y avisos.**
Dado un artefacto de R4Code (`.app`, AppImage, `.deb`, archivo de la CLI),
cuando lo abro,
entonces trae `LICENSE` byte a byte igual al `LICENSE` de la raíz del repo (MIT, T3 Tools Inc.): en `Contents/Resources/LICENSE`, `resources/LICENSE`, `/usr/share/doc/r4code/copyright` y `LICENSE` en la raíz del archivo de la CLI. Settings › Licencias de código abierto sigue listando `third-party-licenses.json`. `TRADEMARK.md` no cambia.

## CLI y servicio

**CA-9 · Comando `r4code` junto a `t3`.**
Dado `t3` instalado en `~/.local/bin/t3`,
cuando instalo la CLI de R4Code (con `scripts/install.sh`, o con "Agregar al PATH" del escritorio, que usa el shim `~/.r4code/bin/r4code`),
entonces queda `~/.local/bin/r4code`, `r4code --help` muestra `r4code` como comando raíz, y `~/.local/bin/t3`, `~/.t3/bin/t3` y la salida de `t3 --version` no cambian.

**CA-10 · Home de la CLI.**
Dado `r4code` instalado,
cuando lo corro sin opciones, entonces usa `~/.r4code`;
cuando defino `R4CODE_HOME=<dir>` o paso `--base-dir <dir>`, entonces usa `<dir>`;
cuando solo está definida `T3CODE_HOME`, entonces la ignora y usa `~/.r4code`.

**CA-11 · Servicio en segundo plano propio.**
Dado el servicio de T3 instalado (o no),
cuando corro `r4code service install`,
entonces se crea `io.github.ram4dev.r4code.service` (launchd, `~/Library/LaunchAgents/io.github.ram4dev.r4code.service.plist`), `r4code.service` (systemd) o la tarea `r4code-<DOMINIO>-<USUARIO>` (Windows). La unidad corre con `R4CODE_HOME` y `R4CODE_BOOT_SERVICE_UNIT`, `r4code service status` la reporta, y la CLI no se niega porque exista el servicio de T3. La definición del servicio de T3 (hash del plist o unidad) y su PID no cambian.

**CA-12 · Mensajes de administración con el comando correcto.**
Dado un mensaje de `r4code service|install|uninstall|update` que sugiere un comando para copiar,
cuando se muestra,
entonces el comando empieza con `r4code`, nunca con `t3`.
Fuera de alcance: los textos traducidos de la UI que mencionan `t3 …` (residual de D16, documentado).

## Actualizaciones

**CA-13 · Feed propio del escritorio.**
Dado un build de R4Code hecho sin variables de repositorio,
cuando miro su `app-update.yml`,
entonces apunta a GitHub `ram4-dev/r4code`. Con `T3CODE_DESKTOP_UPDATE_REPOSITORY` o `GITHUB_REPOSITORY` apunta a ese repo. Con `--mock-updates` y sin esas variables, apunta al mock en localhost. Nunca apunta a `pingdotgg/t3code`.
Estado vacío: mientras `ram4-dev/r4code` no tenga releases, "Buscar actualizaciones" termina en el estado de error de búsqueda que ya existe, con reintento, sin colgarse y sin consultar repos de T3.

**CA-14 · Actualización automática en Linux (AppImage).**
Dado R4Code `0.0.1` (AppImage) abierto junto a T3, con un feed que ofrece `0.0.2`,
cuando busco, descargo y toco "Reiniciar e instalar",
entonces R4Code reinicia en `0.0.2` con "R4-PROJ" intacto. El AppImage de T3, `~/.cache/t3code-updater` y los datos de T3 no cambian.

**CA-15 · Actualización en macOS sin firma (Q5 C).**
Dado R4Code `0.0.1` en macOS, con un feed que ofrece `0.0.2`,
cuando toco "Buscar actualizaciones" (botón de la web, menú de la app o pantalla de recuperación),
entonces se muestra `0.0.2` disponible.
Cuando toco "Descargar",
entonces no se baja el zip, no se detienen los backends ni los túneles, se abre en el navegador `https://github.com/ram4-dev/r4code/releases/tag/v0.0.2` y aparece el aviso "This Mac build can't install updates by itself. Download R4Code 0.0.2 from <url> and replace the app.". El estado vuelve a "disponible" y nunca se ofrece "Reiniciar e instalar".
Error: si no se puede abrir el navegador, el aviso aparece igual y trae la URL.
Remoto: otro dispositivo conectado a esa Mac no ve la opción de actualizar el escritorio (`desktopAppUpdate: false`).
Actualización manual: si reemplazo el `.app` por el de `0.0.2`, abre en `0.0.2` con "R4-PROJ" intacto.

**CA-16 · Actualización de la CLI.**
Dado `r4code` `0.0.1` instalado y un mirror (o `ram4-dev/r4code`) con `0.0.2`,
cuando corro `r4code update 0.0.2 --yes`,
entonces baja `t3-0.0.2-<plataforma>` de `ram4-dev/r4code` (o de `T3CODE_RELEASE_BASE_URL`) a `~/.r4code/runtime/versions/0.0.2`, y `r4code --version` responde `0.0.2`. `t3 --version` y `~/.t3/runtime` no cambian.

**CA-17 · Sin consulta a npm.**
Dado el servidor de R4Code,
cuando un cliente pide la versión publicada del servidor (`serverGetNpmRelease`),
entonces responde que no hay release, sin consultar el registro npm ni `npm view t3`, y la UI no ofrece "actualizar servidor" por npm.

## Desinstalación

**CA-18 · Desinstalar la CLI y el servicio.**
Dado R4Code con CLI y servicio instalados, junto a T3,
cuando corro `r4code uninstall --yes`,
entonces se borran el servicio de R4Code, `~/.local/bin/r4code` y `~/.r4code/runtime`, se conserva `~/.r4code/userdata`, y el launcher `t3`, el servicio de T3 y `~/.t3` quedan intactos.

**CA-19 · Desinstalar el escritorio y los datos.**
Dado R4Code desinstalado con CA-18,
cuando borro la app (macOS: el `.app`; Linux: el AppImage y sus entradas `.desktop`) y las rutas de datos que lista `docs/r4code/distribucion.md`,
entonces no queda ninguna ruta de R4Code de esa lista. `~/Library/LaunchAgents` tiene los mismos archivos y hashes que antes de instalar R4Code. `~/Library/Application Support` y `~/.t3` tienen los mismos nombres de primer nivel que antes (salvo lo que T3 escribió por su cuenta). T3 sigue abriendo con sus proyectos.

## Servicios externos y permisos

**CA-20 · Nada se envía a T3 Tools.**
Dado R4Code sin variables de telemetría,
cuando corre,
entonces no envía analítica (aunque no esté `DO_NOT_TRACK`), y el bundle del servidor no contiene `ingest.t3.codes`, `relay.t3.codes` ni `clerk.t3.codes`. Connect queda apagado.
Si defino `T3CODE_TELEMETRY_HOST` y `T3CODE_TELEMETRY_KEY`, envía solo a ese destino.

**CA-21 · Solo el dueño administra la instalación (Q2 A).**
Dado un servidor de R4Code,
cuando una sesión sin `environment:maintain` pide `server.updateServer`, `server.commitDesktopUpdate` o `server.signalProcess`, entonces se rechaza;
cuando una sesión sin `access:write` crea o revoca un pairing, entonces se rechaza;
cuando `r4code service|install|uninstall|update` corre bajo `sudo` como root sobre el servicio de otro usuario, entonces se niega.
El pairing por defecto no cambia.

## Documentación y medición

**CA-22 · Decisiones documentadas.**
Dado el repo,
cuando abro `docs/r4code/distribucion.md`,
entonces encuentro la identidad de R4Code, dónde viven datos, secretos y logs, cómo instalar, actualizar y desinstalar en macOS, Linux y Windows (incluido abrir un `.app` ad hoc en macOS), los residuales de D16, y las decisiones Q1–Q7, con dominio, relay, firma y distribución móvil como decisiones separadas. `docs/r4code/plan.md` enlaza el documento desde F1.

**CA-23 · Arranque en frío medido.**
Dado T3 (`a8860fa47`) y R4Code compilados en el mismo host,
cuando corro la medición,
entonces queda registrada la mediana y el máximo de 5 arranques en frío por variante, para el escritorio y para la CLI. Si R4Code supera a T3 en más de 20 % en mediana o en máximo, se investiga y se deja la explicación antes del merge.

## Anchos de pantalla y UI

El repo no define anchos obligatorios. Los cambios de UI se limitan a reemplazar el SVG del wordmark y del ícono, conservando el tamaño, y al About nativo. Se revisan en la pasada integrada (`test-t3-app`) con la ventana del escritorio a ancho completo y con el sidebar angosto, y se registra la revisión de UI antes del merge, como pide el ticket.

## Fuera de alcance

- La prosa "T3 Code" y los comandos `t3 …` dentro de catálogos traducidos (R1).
- Renombrar `T3CODE_*` fuera de las tres variables de identidad, los paquetes `@t3tools/*` y el paquete `t3`.
- Publicar releases, npm, AUR o stores. Firmar. Dominio, relay, Clerk. App móvil propia.
- Importar datos de T3 a R4Code.
- Servicio systemd y `.deb` reales en Linux (los cubren los tests de configuración; el servicio real se prueba con launchd en la Mac).
- Hardware Windows.
- Las colisiones residuales de D16.

---
type: research
issue: 4
questions: [4, 5]
---

# Research: navegador embebido de escritorio (P4) y conexiones MCP externas (P5)

## Summary

- Cada perfil de navegador es una partición de Electron derivada por hash del scope; las particiones `persist:` se guardan en disco bajo el userData de Electron, la de incógnito es efímera.
- `BrowserImport` solo copia cookies de otro navegador instalado hacia una partición; no importa contraseñas, passkeys ni storage. Respeta la política gestionada `browserCookieImport`.
- La automatización pasa por CDP: el desktop publica un relay del debugger de cada pestaña por file descriptors de bootstrap; el server lo expone como WebSocket loopback y Playwright (`connectOverCDP`) se conecta. `PreviewAutomationBroker` solo correlaciona pedidos y respuestas entre herramientas MCP y el host que las ejecuta (desktop o navegador propio del server).
- Los passkeys en la pestaña solo funcionan en macOS empaquetado con metadatos de build; en otras plataformas no hay backend.
- Al agente se le exponen 12 herramientas `preview_*` y 2 `t3_preview_*`; no existen tools para importar cookies ni para elegir passkeys.
- Las conexiones a servidores MCP externos son un "gateway" (Labs, `mcpGatewayEnabled`): el agente habla con `/mcp/up/<name>` de T3 con su bearer de sesión, y T3 agrega el token OAuth del upstream en el último salto.
- Los tokens upstream viven en `ServerSecretStore` (archivos `.bin`, dir 0700, archivo 0600), con clave por (nombre, URL) del servidor, no por hilo ni por usuario.
- Sign-out borra el secreto local y corta relays; no hay llamada de revocación al upstream.
- `McpWebhookTransport` NO es un cliente MCP saliente: entrega webhooks de eventos del `/mcp` propio de T3 a clientes externos.
- Al reiniciar: sobreviven los tokens y la configuración; se pierden bindings del gateway, credenciales de sesión MCP, sign-ins pendientes y cache de discovery (todo en memoria).

## Detailed Findings

### P4.1 Las particiones de sesión se derivan por hash del scope y persisten salvo incógnito

- Prefijos: `persist:t3code-preview-` y `t3code-preview-ephemeral-`; marcador `profile-` para perfiles con nombre (`apps/desktop/src/preview/BrowserSession.ts:24-27`).
- `getPartition` = prefijo + (`profile-`) + sha256(scope) truncado a 20 hex (`BrowserSession.ts:683-700`).
- `getSession` cachea `session.fromPartition(partition)` en un `SynchronizedRef` (`BrowserSession.ts:702-722`, `:940-962`). Instala permisos permitidos, user-agent Chrome global y confianza de certificados (`:29-37`, `:716-724`).
- Scope: perfil default = `environmentId` pelado, para conservar logins viejos; perfil con nombre = `JSON.stringify([environmentId, profileId])` con namespace `profile`; incógnito = no persistente (`apps/desktop/src/ipc/methods/preview.ts:324-340`).
- Perfiles integrados: `Default` (persistent) e `Incognito`; los de usuario se fuerzan a persistentes (`packages/contracts/src/browserProfile.ts:31-50`).
- Aprobaciones de certificados se guardan en un archivo dentro de `storagePath` de la sesión; `clearCookies` las revoca y cierra conexiones, y olvida decisiones de cámara/micrófono (`BrowserSession.ts:445-452`, `:508-509`, `:649-690`, `:972-1010`).
- Un webview solo es aceptado si su partición empieza con alguno de los dos prefijos (`BrowserSession.ts:968-970`).
- Call-tree de IPC: `previewClearCookies/Cache` -> `PreviewManager.clearCookies` (`Manager.ts:4322-4340`) -> `BrowserSession.clearCookies(partitions?)`; sin `profileId` limpia todas.

Testing: `BrowserSession.test.ts`, `Manager.test.ts`; Electron mockeado, vitest (`vp test run`).

### P4.2 BrowserImport copia cookies de otro navegador a una partición

- Servicio `BrowserImport` con `listSources` e `importCookies` (`apps/desktop/src/preview/BrowserImport/BrowserImport.ts:117-128`, `:209-355`).
- Fuentes y perfiles: `BROWSER_IMPORT_SOURCES`, motores `chromium|firefox|safari` (`BrowserImport/Sources.ts:13`, `:83`); el perfil pedido debe estar en el listado propio (anti-traversal) (`BrowserImport.ts:262-271`).
- Política: `checkBrowserImportPolicy` niega si `limits.browserCookieImport === false` o si la política no se puede leer (`BrowserImport.ts:77-92`).
- Lectura según motor: `readChromiumCookies` (clave de Keychain/DPAPI/secreto Linux: `ChromiumKeys.ts`, `LinuxBrowserSecret.ts`), `readFirefoxCookies`, `readSafariCookies` (`BrowserImport.ts:288-309`); copia snapshot de la DB (`CookieDatabase.ts:47`).
- Escritura: `session.cookies.set` por cookie, errores individuales se cuentan como `skipped`, luego `flushStore()`; devuelve `imported`, `skipped`, `skippedDomains` (máx. 20) (`BrowserImport.ts:157-207`).
- Destino: `browserSession.getSession(scope, persistent, namespace)` con el mismo `resolvePartitionScope` (`ipc/methods/preview.ts:445-461`, `BrowserImport.ts:333-345`).
- Call-tree: renderer -> IPC `PREVIEW_IMPORT_COOKIES_CHANNEL` -> `importBrowserCookies` -> `BrowserImport.importCookies` -> `readXCookies` -> `writeCookies`.
- Solo cookies; no hay lectura de contraseñas, localStorage ni passkeys en este módulo (no encontrado en `BrowserImport/`).

Testing: un `.test.ts` por archivo (`BrowserImport.test.ts`, `ChromiumCookies.test.ts`, `FirefoxCookies.test.ts`, `SafariCookies.test.ts`, `Sources.test.ts`, `SafariPermission.test.ts`).

### P4.3 La automatización es CDP: relay en desktop, Playwright en server, broker para correlación

- `CdpRelay.createCdpRelayConnection(target, ...)` emula un navegador CDP sobre una sola pestaña: solo anuncia su página, rechaza `Target.attachToTarget` de otras y comandos no soportados (`apps/desktop/src/preview/CdpRelay.ts:90-262`). Electron admite un solo debugger por webContents, así que se comparte el del manager (`CdpRelay.ts:1`).
- `DesktopBrowserHost.relayFor(tab)` arma el relay, ordena input, capturas y screencasts y marca `tab.agentUsed` cuando el input viene del agente (`DesktopBrowserHost.ts:535-714`). Bloquea input relayed mientras hay una anotación activa (`:545-552`).
- Transporte: `DesktopBrowserChannel` en el server abre un endpoint loopback secreto con WebSocket CDP y reenvía frames del debugger por fds de bootstrap del proceso desktop (`apps/server/src/preview/DesktopBrowserChannel.ts:1-60`; desktop: `DesktopBackendManager.ts:1010-1011`).
- Solo un backend desktop en la misma máquina obtiene este canal; el server hace `chromium.connectOverCDP(endpoint, { isLocal: true })` (`apps/server/src/preview/ServerBrowserContexts.ts:302-310`).
- Alternativa: el server tiene su propio navegador Playwright (`ServerBrowser.ts`, 4030 líneas) que se registra en el broker con `SERVER_BROWSER_AUTOMATION_CLIENT_ID` (`ServerBrowser.ts:102`, `:1047`, `:3312`).
- `PreviewAutomationBroker` (Effect service): `connect(host)` devuelve un stream de pedidos para el host; `focusHost`, `respond`, `invoke` (`apps/server/src/mcp/PreviewAutomationBroker.ts:62-79`). Estado: clientes, asignaciones por sesión de proveedor, pendientes (`:92-126`). Un lease fija una sesión de proveedor a un host/pestaña; failover solo si el host se desconecta (tests abajo).
- Call-tree de una herramienta: agente -> `/mcp` -> `preview_*` (`toolkits/preview/handlers.ts:193-291`) -> `PreviewAutomationBroker.invoke(operation)` -> host (`ServerBrowser` o desktop) -> `broker.respond`.

Testing: `PreviewAutomationBroker.test.ts` (leases, failover, entornos distintos, reemplazo de stream); `CdpRelay.test.ts` (describe-blocks por sesiones, descargas, presupuesto de payload, reconexión); `DesktopBrowserHost.test.ts`; `toolkits/preview/handlers.test.ts`.

### P4.4 Passkeys: puente WebAuthn solo en macOS empaquetado

- `PreviewPasskeys` con `bridgeEnabled`, `configure`, `installSessionHandlers`, `attachGuest` (`apps/desktop/src/preview/Passkeys.ts:48-56`).
- El backend solo existe para `darwin` (`backendFor`, `Passkeys.ts:115-116`) y si el `package.json` trae `t3codeWebAuthn.browserPasskeys === true`; Touch ID usa `touchIdKeychainAccessGroup` vía `app.configureWebAuthn` (`:20-40`, `:119-146`).
- El guest invoca `PASSKEY_CREATE_CHANNEL`/`PASSKEY_GET_CHANNEL`; `PasskeyBridge` traduce credenciales y errores DOM (`PasskeyBridge.ts:1-40`); `PasskeyBackendMac` usa `electron-webauthn`, solo ES256, y exige entitlement de navegador administrado de Apple (`PasskeyBackendMac.ts:1-45`).
- El origen usado es el del frame comprometido, no el que dice la página (`PasskeyBackend.ts:3-7`).
- Se engancha por guest en `Manager.ts:1740` y por sesión en `Manager.ts:4295`.
- Linux/Windows: sin backend (no encontrado).

Testing: `Passkeys.test.ts`, `PasskeyBridge.test.ts`.

### P4.5 Superficie MCP del navegador

- Herramientas `preview_*` (`apps/server/src/mcp/toolkits/preview/tools.ts:60-227`): status, open, dialog, navigate, resize, set_appearance, snapshot, act, evaluate, wait_for, recording_start, recording_stop. `preview_open` y `preview_status` aceptan/listan perfiles (`:62`).
- Controles de usuario: `t3_preview_list`, `t3_preview_close` (`toolkits/previewControls/tools.ts:26`, `:42`).
- Acceso: lecturas `readsAsCaller` (status, snapshot, wait_for), el resto `actsAsCaller` (`toolkits/preview/handlers.ts:193-291`); un cliente MCP de solo lectura no puede ejecutar los que cambian estado (`McpToolAccess.ts:126-131`).
- Operaciones del contrato: v1 = status, open, navigate, snapshot, click, type, press, scroll, evaluate, waitFor, recordingStart/Stop; más resize, setColorScheme; el server suma dialog, close, upload, hover, select, drag (`packages/contracts/src/previewAutomation.ts:25-60`).
- Cada pestaña tiene dueño `agent|human|unclaimed` (`previewAutomation.ts:68`).
- Importación de cookies, borrado de datos y passkeys no están expuestos por MCP (no encontrado en `toolkits/preview*`).

Testing: `toolkits/preview/tools.test.ts`, `handlers.test.ts`, `previewControls/handlers.test.ts`, `McpToolAccess.test.ts`.

### P5.1 Dos audiencias MCP: clientes externos entran a `/mcp`; T3 sale a upstreams solo por el gateway

- Clientes externos entran con PKCE OAuth, audiencia `mcp-client`, acceso de solo lectura o techo de modo (`docs/internals/04_environment-auth.md:51-60`).
- Saliente: `McpClientOAuth` inicia sesión en servidores MCP HTTP "de los agentes" y guarda tokens en el store de secretos; solo el gateway los lee (`apps/server/src/mcp/McpClientOAuth.ts:1-3`).
- `AgentMcpServers` solo lista servidores declarados en archivos de config de otros agentes (Claude `.claude.json`, Codex `config.toml`, Cursor `mcp.json`, Kiro, ...) para ofrecerlos en Settings; es de solo lectura y no escribe config del proveedor (`apps/server/src/mcp/AgentMcpServers.ts:1-4`, `:211-247`, `:298-358`). Valores sensibles escritos en claro quedan para reingresar; solo se copian referencias `${VAR}` (`:46-60`).
- `McpWebhookTransport` es el guard de callbacks de eventos que T3 envía a clientes externos: solo IPs globales, sin redirects, lookup fijado contra DNS rebinding; excepción por `T3CODE_MCP_WEBHOOK_ALLOWED_HOSTS` (`McpWebhookTransport.ts:11-18`, `:71-128`; uso en `McpHttpServer.ts:1887-1904`, principal = `client.sessionId` en `:1871-1881`). No inicia conexiones a servidores MCP.

Testing: `AgentMcpServers.test.ts`, `McpWebhookTransport.test.ts`, `McpClientOAuth.test.ts`, `mcpApps/McpSignIn.test.ts`.

### P5.2 Credenciales: sign-in por pegado de callback, almacenamiento por (nombre, URL), sin revocación upstream

- `start`: discovery del servidor, registro dinámico o cliente configurado, redirect `http://127.0.0.1:<port>/callback` que el usuario pega de vuelta (`McpClientOAuth.ts:487-556`, `:239-246`); `complete` canjea el código (`:557-640`). Sign-in pendiente caduca a 10 min (`:87`).
- Control de confianza: el token endpoint debe estar en el origen del issuer o fijado en settings; un client secret de settings solo va allí (`:153-236`).
- Clave de almacenamiento: `mcp-client-oauth-<sha256(nombre\0url)[0:32]>` (`:305-312`); el grant guarda `accessToken`, `refreshToken`, `expiresAt`, `tokenEndpoint`, `clientId`, `issuer`, `resource`, `url` (`:35-57`). Un cambio de URL exige nuevo sign-in (`readStored` filtra por `token.url`, `:383-396`).
- Store: `ServerSecretStore`, directorio `secretsDir` 0700 y archivos `.bin` 0600 (`apps/server/src/auth/ServerSecretStore.ts:174-189`, `:233`).
- Refresh con margen 5 min bajo lock por servidor; un grant rotado que no se pudo guardar queda en `unsaved` en memoria; solo un rechazo explícito del issuer borra el grant (`McpClientOAuth.ts:86`, `:659-740`).
- Revocación: `signOut` borra el secreto, cancela pendientes, cuenta el sign-out y corta relays vía `gateway.serverChanged` (`McpClientOAuth.ts:781-799`, `mcpApps/McpSignIn.ts:627-642`). No hay llamada a un endpoint de revocación del upstream (no encontrado en `McpClientOAuth.ts`). Funciona aunque Labs esté apagado.

Testing: `McpClientOAuth.test.ts` levanta un servidor OAuth falso y cubre refresh, endpoints no confiables, secretos, Basic auth y códigos de error.

### P5.3 Identidad: el agente usa su bearer de sesión de hilo; el upstream ve siempre el mismo token del servidor

- Bearer entrante: credencial de sesión del proveedor resuelta por `McpSessionRegistry.resolve`; no vale un cliente externo ni un entorno vinculado (`apps/server/src/mcp/McpGatewayHttp.ts:111-142`).
- Prechequeos por llamada: Origin prohibido (403), credencial, ruta del hilo (`gateway.upstream`: binding vigente, credencial no reemplazada, servidor ruteado) y `gatewayStillAllows` contra settings actuales (`:117-158`, `McpGateway.ts:~195-215`, `mcpGatewayPolicy.ts:57-74`).
- Ruteo: `McpGateway.route` reescribe el servidor a `<endpoint>/up/<name>` con el bearer T3 solo si `oauth.holdsToken`; los demás servidores se entregan sin client secret (`McpGateway.ts:150-190`).
- Salto saliente: se descartan headers `Authorization` configurados, se pone `Bearer <token T3-held>`, `redirect: manual`; ante 401 refresca una vez y reintenta; luego 401 `mcp_sign_in_required` y aviso al hilo (`McpGatewayHttp.ts:185-285`). 3xx del upstream = 502.
- Los ids de sesión MCP del upstream pertenecen a la credencial que los creó; otro id se responde 404 (`McpGatewayHttp.ts:160-165`).
- Identidad upstream: un único grant por (nombre, URL); no hay mapeo por hilo, usuario o dispositivo (no encontrado).
- Límites: cuerpo máximo `MAX_REQUEST_BYTES` (413), métodos GET/POST/DELETE (`McpGatewayHttp.ts:~118-124`, `:166-173`).

Testing: `McpGateway.test.ts` (también referencia `McpGatewayHttp`), `mcpGatewayPolicy.test.ts`, `McpSessionRegistry.test.ts`.

### P5.4 Reinicio: persiste el token; el estado de ruteo y las credenciales de sesión se rehacen

- Persistente: grants OAuth (secretos), `mcpGatewayEnabled` y servidores en settings (`packages/contracts/src/settings.ts:1574`).
- En memoria: `bindings`, `policyEpoch`, `serverEpochs` de `McpGateway` (`McpGateway.ts:121-123`); `pending`, `discovered`, `unsaved`, `signOuts` de `McpClientOAuth` (`McpClientOAuth.ts:270-278`); registros de `McpSessionRegistry` (`McpSessionRegistry.ts:99`).
- Consecuencia visible en código: tras reiniciar, `McpGateway.upstream` devuelve `undefined` (404) hasta que `route` se llame de nuevo al preparar la sesión del proveedor; un `unsaved` no guardado se pierde y el refresh token viejo podría haber sido retirado por el issuer (comentario en `McpClientOAuth.ts:714-717`). Qué ocurre en cada proveedor al reabrir sesión: no verificado aquí.

Testing: no hay test de reinicio dedicado; los tests construyen los layers en memoria.

## Code References

- `apps/desktop/src/preview/BrowserSession.ts:24-27`, `:683-722`, `:940-1031`
- `apps/desktop/src/ipc/methods/preview.ts:324-340`, `:436-461`
- `apps/desktop/src/preview/BrowserImport/BrowserImport.ts:77-92`, `:157-207`, `:209-355`
- `apps/desktop/src/preview/CdpRelay.ts:90-262`; `DesktopBrowserHost.ts:535-714`
- `apps/desktop/src/preview/Passkeys.ts`, `PasskeyBridge.ts`, `PasskeyBackendMac.ts`
- `apps/server/src/preview/DesktopBrowserChannel.ts`, `ServerBrowserContexts.ts:302-310`, `ServerBrowser.ts:1047`
- `apps/server/src/mcp/PreviewAutomationBroker.ts:62-126`, `:527-744`
- `apps/server/src/mcp/toolkits/preview/tools.ts`, `handlers.ts:193-291`; `toolkits/previewControls/tools.ts`
- `packages/contracts/src/previewAutomation.ts:25-60`, `browserProfile.ts:31-50`
- `apps/server/src/mcp/McpClientOAuth.ts:35-57`, `:239-246`, `:383-411`, `:487-640`, `:659-799`
- `apps/server/src/mcp/McpGateway.ts:19-86`, `:120-311`; `McpGatewayHttp.ts:95-285`; `mcpGatewayPolicy.ts:57-93`
- `apps/server/src/mcp/AgentMcpServers.ts`, `McpWebhookTransport.ts`, `McpHttpServer.ts:1871-1904`
- `apps/server/src/mcpApps/McpSignIn.ts:627-642`; `apps/server/src/auth/ServerSecretStore.ts:174-233`
- Docs: `docs/internals/04_environment-auth.md:51-60`, `docs/internals/05_remote.md:55-70` (túnel loopback de previews remotos), `docs/internals/03_providers.md:75-76`

## Open Questions

- Dónde exactamente guarda Electron los datos de las particiones `persist:` en cada SO y si el `userData` de desktop dev se separa del real: no verificado (se usa `session.fromPartition`).
- Qué proveedores reciben servidores ruteados por el gateway (solo "para otro proveedor las tools vuelven sin cambios", `McpGateway.ts:56-58`); no se revisó la lista por driver.
- Si existe cualquier flujo que ejecute `McpClientOAuth` sin interacción del usuario (el sign-in exige pegar el callback; solo `McpSignIn.ts:304` lo inicia).
- Comportamiento de reconexión de sesiones de proveedor tras reiniciar el server (re-`route`, re-`issue`): no trazado.
- Límites de tasa o términos del upstream al automatizar: fuera del código (ver P2 de otro documento).

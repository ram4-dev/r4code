---
task: issue-4-d1-dot-proxy
type: spec
status: lista
design: 03-design-discussion-dot-proxy.md
---

# Spec · D1 · Decisión de capacidad de dots

Alcance chico: dos archivos de documentación. Por eso funcional, técnica y tareas van juntas.

## 1. Funcional

### Comportamiento observable

Quien lee el plan de R4Code sabe que D1 se cerró sin ensayo, que dots no es viable como proxy nativo, que P1 depende solo de G1 y que P2 está bloqueado para dots. El detalle (qué operación, por qué canal, con qué fuente y qué lo reabriría) está en un solo documento enlazado.

### Criterios de aceptación

- **CA-1 · Veredicto y entorno.** Dado `docs/r4code/proxy-dots.md`, cuando se lee su encabezado, entonces dice el veredicto global "no viable como proxy nativo" con su motivo en dos frases como máximo, el entorno con el texto exacto `solo documentación pública, consultada el 2026-12-06, sin cuenta`, y que no hubo ensayo empírico por decisión del dueño en la issue #4.
- **CA-2 · Matriz completa.** Dada la matriz del documento, cuando se busca cada operación del ticket (vincular, identidad, enviar, respuesta literal, continuar en ChatGPT, retorno del mensaje externo, cerrar y volver, espontáneos, historial previo, revocación, reintento, llamada, retorno de audio, puente con la UI oficial), entonces cada una aparece en al menos una fila con canal, veredicto del vocabulario `soportado | parcial | no soportado | bloqueado: <motivo> | no probado: <motivo>` y fuente. Un canal sin sincronización completa lo dice en su fila.
- **CA-3 · Fuentes verificables.** Dada cada cita textual de la matriz, cuando se descarga su URL el día de la revisión, entonces la cita aparece en la página. Las filas sin cita dicen "sin documentación" con el alcance de la búsqueda, o citan la regla del ticket.
- **CA-4 · Bloqueos y salida.** Dada la sección "Qué bloquea P1 y P2", entonces dice que P1 queda bloqueado para dots y avanza con Grok Bot solo si G1 prueba la ida y vuelta, que P2 queda bloqueado para dots, y en qué condiciones se reabre D1.
- **CA-5 · Plan exacto.** Dado `docs/r4code/plan.md`, entonces la base de P1 es `G1, H1, A1`, la base de P2 dice que está bloqueado para dots por D1, la fila G1/D1 enlaza `proxy-dots.md` y la sección "G1 y D1" tiene un párrafo propio que dice que D1 se cerró sin ensayo y que los puntos siguen vigentes para G1. Todo enlace relativo nuevo resuelve a un archivo existente.
- **CA-6 · Sin duplicación.** Dado `plan.md`, entonces no contiene la matriz, citas de OpenAI ni la lista de motivos: solo dependencias y el enlace (dos apariciones de `proxy-dots.md`).
- **CA-7 · Alcance y privacidad.** Dada la rama, entonces fuera de `.humanlayer/` solo cambian `docs/r4code/plan.md` y `docs/r4code/proxy-dots.md`. El documento no tiene handles, correos, capturas, transcripciones, secretos ni datos de cuenta.
- **CA-8 · Checks.** Cuando se corre `vp run check:changed` en la raíz, entonces pasa (incluye el formateo de `plan.md`).

### Criterios del ticket no ejecutados por decisión del dueño

Motivo común: respuesta a Q2 en el design discussion ("Cerrar: no viable con dot").

| Criterio del ticket                                                                       | Estado                                                                            |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Vincular un dot existente, confirmar identidad y probar el canal con una cuenta de ensayo | No ejecutado por decisión. La matriz da el veredicto documental de identidad.     |
| Enviar, respuesta literal, continuar, cerrar y volver, espontáneos, historial, revocación | No ejecutado por decisión. Filas de Slack en "no probado: cerrado por decisión…". |
| Llamada con el bot real, retorno de audio, puente con UI oficial, duplicados y latencia   | No ejecutado por decisión. Veredicto documental; sin mediciones.                  |
| Matriz, entorno, veredicto por operación y qué bloquea la entrega                         | Cubierto por CA-1 a CA-4 (entorno: solo documentación, sin cuenta).               |

### Fuera de alcance

- Ensayo con cuenta, Slack, perfil de navegador o sesión delegada en la Mac.
- Código, contratos, tests, UI, traducciones y clientes: no hay superficie de producto.
- La frase de visión "Grok Bot o dots" de "Qué debería poder hacer Ramiro" y la regla de "Seguimiento en GitHub": siguen exactas o son decisión de producto del dueño.
- Cerrar la issue #4 y comentar en ella: lo hace el coordinador después del merge.

## 2. Técnica

### Forma de los datos

- **A · Veredicto dentro de `plan.md`.** Una subsección con matriz y reglas. Un archivo menos, pero el plan tendría dos dueños de la misma información y crecería con detalle que deriva (AGENTS.md, Documentation).
- **B · `proxy-dots.md` dueño de la capacidad, `plan.md` dueño de las dependencias (elegida).** Fila `{ operación, canal, veredicto, fuente }`. Quien consume (P1, P2, la comparación con G1) lee un veredicto por operación y no necesita conocer las fuentes. Vocabulario de veredictos igual al de G1; sin columnas de observación, duplicados ni latencia porque no hubo ensayo.

### Contenido de `docs/r4code/proxy-dots.md`

Orden y texto mínimo. El implementador puede ajustar redacción sin cambiar veredictos ni citas.

1. Título `# Capacidad de dots como proxy (D1)`.
2. **Veredicto:** "No viable como proxy nativo." Motivo: dots no ofrece a terceros un canal programático para escribirle y leer sus respuestas, y los términos de OpenAI prohíben extraer Output de forma automática; la llamada existe solo dentro de la app oficial. Slack es un canal documentado del dueño, pero no se probó y no tendría sincronización completa.
3. **Entorno:** `solo documentación pública, consultada el 2026-12-06, sin cuenta`. Sin ensayo empírico por decisión del dueño en la [issue #4](https://github.com/ram4-dev/r4code/issues/4).
4. **Vocabulario:** `soportado | parcial | no soportado | bloqueado: <motivo> | no probado: <motivo>` (el mismo de G1).
5. **Matriz:**

| Operación                                                 | Canal                                   | Veredicto                                                                        | Fuente                                                                                                                                                                                                                                      |
| --------------------------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Enviar y recibir respuesta literal                        | API, webhook, Apps SDK o MCP entrante   | no soportado                                                                     | Sin documentación: búsqueda en `developers.openai.com/llms.txt`, guías de API, Realtime, MCP y apps, y documentación de dots (2026-12-06).                                                                                                  |
| Enviar y recibir respuesta literal                        | Slack, DM del dueño                     | no probado: cerrado por decisión del dueño                                       | "Connect Slack in your dot's profile" y "By default, your dot responds to you in Slack" ([canales](https://learn.chatgpt.com/docs/dots/channels)).                                                                                          |
| Enviar y recibir respuesta literal                        | Texting (iMessage o RCS)                | no soportado: solo el teléfono del dueño                                         | "Your dot can only text you" ([canales](https://learn.chatgpt.com/docs/dots/channels)).                                                                                                                                                     |
| Puente con la UI oficial (enviar, leer, historial, audio) | Perfil de navegador automatizado        | bloqueado: los términos prohíben la extracción programática                      | "Automatically or programmatically extract data or Output" ([Terms of Use](https://openai.com/policies/row-terms-of-use/)).                                                                                                                 |
| Enviar en nombre de otra persona                          | Todos                                   | no soportado                                                                     | "Only a dot's owner can direct it" ([ayuda](https://help.openai.com/articles/20001554)).                                                                                                                                                    |
| Vincular e identidad estable                              | Todos                                   | parcial: handle visible; dot ID o service account solo para admins Enterprise    | "default handle is" ([primeros pasos](https://help.openai.com/en/articles/20001530-getting-started-with-your-dot)); "The identity is the dot's service account" ([guía admin](https://learn.chatgpt.com/docs/enterprise/dots-admin-guide)). |
| Continuar en ChatGPT y retorno del mensaje externo        | Slack                                   | no soportado: sin sincronización completa                                        | "Slack conversations show the messages exchanged there; they don't mirror every message from other channels" ([canales](https://learn.chatgpt.com/docs/dots/channels)).                                                                     |
| Historial previo                                          | Slack                                   | parcial: solo mensajes de Slack, memoria compartida; sin sincronización completa | "Changing channels doesn't reset its memory" y la cita anterior ([canales](https://learn.chatgpt.com/docs/dots/channels)).                                                                                                                  |
| Eventos espontáneos                                       | Slack                                   | no probado: cerrado por decisión del dueño                                       | "a proactive assistant in ChatGPT" ([primeros pasos](https://help.openai.com/en/articles/20001530-getting-started-with-your-dot)).                                                                                                          |
| Cerrar y volver; reintento incierto                       | Slack                                   | no probado: cerrado por decisión del dueño                                       | Sin documentación específica.                                                                                                                                                                                                               |
| Revocación y reintento tras revocar                       | Slack                                   | no probado: cerrado por decisión del dueño; la revocación tiene dos lugares      | "Turning off a dot's Slack identity doesn't remove its access" ([guía admin](https://learn.chatgpt.com/docs/enterprise/dots-admin-guide)).                                                                                                  |
| Llamada con el dot                                        | App oficial, botón de teléfono          | parcial: solo dentro de la app oficial y la inicia una persona                   | "To call your dot, open its conversation and select the phone button" y "Calls initiated by your dot are planned for after launch" ([canales](https://learn.chatgpt.com/docs/dots/channels)).                                               |
| Llamada con el dot                                        | Texting                                 | no soportado                                                                     | "Group chats, phone calls, and FaceTime aren't currently supported through texting" ([canales](https://learn.chatgpt.com/docs/dots/channels)).                                                                                              |
| Llamada con la identidad del dot                          | Realtime API u otra API de voz genérica | no soportado: no tiene la identidad ni el contexto del dot                       | Regla de la issue #4: "Una API genérica de voz no prueba esa identidad". La [guía Realtime](https://developers.openai.com/api/docs/guides/realtime) no menciona dots fuera de la navegación.                                                |
| Retorno de audio a R4Code                                 | Todos                                   | bloqueado: sin transporte documentado fuera de la app oficial                    | Fila "Llamada con el dot · App oficial" y fila del puente.                                                                                                                                                                                  |
| Canal futuro                                              | Email propio del dot                    | no soportado: solo anunciado                                                     | "Soon, your dot will have its own email address" ([anuncio](https://openai.com/index/bringing-dots-to-more-people-in-chatgpt/)).                                                                                                            |

6. **Qué bloquea P1 y P2:**
   - P1 necesita enviar y leer la respuesta literal desde R4Code: bloqueado para dots. Avanza con Grok Bot solo si G1 prueba la ida y vuelta.
   - P2 necesita las capacidades reales del segundo proveedor: bloqueado para dots, porque ninguna operación queda soportada para R4Code.
   - Reabrir D1 si OpenAI publica un canal programático para escribirle y leer a un dot (API, MCP entrante, email propio) con términos que lo permitan, o si el dueño decide probar Slack aceptando "sin sincronización completa" y sin llamada.

### Cambios en `docs/r4code/plan.md`

1. Fila G1/D1 de "Etapas y dependencias", columna "Resultado verificable": agregar al final `. D1: [dots no es viable como proxy nativo](proxy-dots.md)`.
2. Fila P1, columna "Base": `G1 o D1, H1, A1` → `G1, H1, A1`.
3. Fila P2, columna "Base": `P1 y ensayo del proveedor` → `P1 y ensayo del proveedor (bloqueado para dots por D1)`.
4. Sección "### G1 y D1 · Dos ensayos de proxy": párrafo nuevo después del tercer punto, sin tocar el primer párrafo (lo edita G1): `D1 se cerró sin ensayo con cuenta por decisión del dueño. La [decisión de capacidad de dots](proxy-dots.md) explica el veredicto y qué lo reabriría. Los puntos anteriores siguen vigentes para G1.`
5. `vp fmt docs/r4code/plan.md`. Alinea las tres tablas (unas 33 líneas sin cambio de contenido); `check:changed` lo exige y G1 producirá las mismas líneas.

### Migraciones, compatibilidad y seguridad

- Sin migraciones ni cambios de runtime. El rollback es revertir el commit.
- No se usa ninguna cuenta, token ni sesión. El documento contiene solo citas públicas. No incluir handles reales, correos, capturas ni contenido de conversaciones.

### Archivos

| Archivo                     | Cambio                                  | Tarea |
| --------------------------- | --------------------------------------- | ----- |
| `docs/r4code/proxy-dots.md` | Nuevo, contenido de la sección anterior | T1    |
| `docs/r4code/plan.md`       | Cuatro ediciones y formateo             | T2    |

### Verificación por criterio

No hay tests unitarios ni E2E: no hay código. Cada criterio tiene un comando o revisión.

| CA   | Verificación                                                                                                                                                                                                                                                           | Tarea |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| CA-1 | `grep -F 'no viable como proxy nativo' docs/r4code/proxy-dots.md` y `grep -F 'solo documentación pública, consultada el 2026-12-06, sin cuenta' docs/r4code/proxy-dots.md` devuelven líneas; lectura del encabezado.                                                   | T1    |
| CA-2 | Bucle de §3 "Operaciones" sin `FALTA`; revisión de que cada fila tiene uno de los cinco veredictos y que `bloqueado`/`no probado` llevan motivo.                                                                                                                       | T1    |
| CA-3 | Bucle de §3 "Citas" sin `FALTA`; revisión de que cada cita en inglés de la matriz está en la lista de §3 y de que la regla de la issue #4 figura en `gh issue view 4 --repo ram4-dev/r4code`. Salida pegada en Verification del PR.                                    | T1    |
| CA-4 | Lectura de la sección "Qué bloquea P1 y P2": tres puntos (P1, P2, reabrir).                                                                                                                                                                                            | T1    |
| CA-5 | `grep -n 'G1, H1, A1' docs/r4code/plan.md` (fila P1); `grep -nF 'bloqueado para dots por D1' docs/r4code/plan.md`; `grep -nF 'D1 se cerró sin ensayo' docs/r4code/plan.md`; bucle de §3 "Enlaces" sin `ROTO`.                                                          | T2    |
| CA-6 | `grep -c 'proxy-dots.md' docs/r4code/plan.md` = 2; `grep -c -e learn.chatgpt.com -e openai.com/policies -e openai.com/index docs/r4code/plan.md` = 0; `git diff -w origin/main -- docs/r4code/plan.md` solo muestra las cuatro ediciones y filas separadoras de tabla. | T2    |
| CA-7 | `git diff --name-only origin/main...HEAD -- . ':(exclude).humanlayer'` lista exactamente los dos archivos; `grep -nE -e '@[a-z0-9-]+-dot' -e '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+[.][a-z]{2,}' docs/r4code/proxy-dots.md` no devuelve nada.                               | T2    |
| CA-8 | `vp run check:changed` pasa (si `vp` no está en PATH: `./node_modules/.bin/vp run check:changed`).                                                                                                                                                                     | T2    |

## 3. Scripts de verificación

Correr desde la raíz del worktree. Probados el 2026-12-06: las 15 citas aparecen.

**Citas** (CA-3). Guardar la lista en el scratchpad, no en el repo.

```bash
cat > "$SCRATCH/citas.tsv" <<'EOF'
https://learn.chatgpt.com/docs/dots/channels	Connect Slack in your dot's profile
https://learn.chatgpt.com/docs/dots/channels	By default, your dot responds to you in Slack
https://learn.chatgpt.com/docs/dots/channels	Changing channels doesn't reset its memory
https://learn.chatgpt.com/docs/dots/channels	Slack conversations show the messages exchanged there; they don't mirror every message from other channels
https://learn.chatgpt.com/docs/dots/channels	Your dot can only text you
https://learn.chatgpt.com/docs/dots/channels	Group chats, phone calls, and FaceTime aren't currently supported through texting
https://learn.chatgpt.com/docs/dots/channels	To call your dot, open its conversation and select the phone button
https://learn.chatgpt.com/docs/dots/channels	Calls initiated by your dot are planned for after launch
https://help.openai.com/en/articles/20001530-getting-started-with-your-dot	a proactive assistant in ChatGPT
https://help.openai.com/en/articles/20001530-getting-started-with-your-dot	default handle is
https://help.openai.com/articles/20001554	Only a dot's owner can direct it
https://learn.chatgpt.com/docs/enterprise/dots-admin-guide	The identity is the dot's service account
https://learn.chatgpt.com/docs/enterprise/dots-admin-guide	Turning off a dot's Slack identity doesn't remove its access
https://openai.com/policies/row-terms-of-use/	Automatically or programmatically extract data or Output
https://openai.com/index/bringing-dots-to-more-people-in-chatgpt/	Soon, your dot will have its own email address
EOF
while IFS=$'\t' read -r url cita; do
  grep -qF -- "$cita" docs/r4code/proxy-dots.md || echo "FALTA en doc :: $cita"
  curl -sL -m 20 -A 'Mozilla/5.0' "$url" | sed "s/&#x27;/'/g; s/&#39;/'/g; s/&rsquo;/'/g; s/’/'/g" \
    | grep -qF -- "$cita" && echo "OK $cita" || echo "FALTA en fuente :: $url :: $cita"
done < "$SCRATCH/citas.tsv"
```

**Operaciones** (CA-2).

```bash
for op in vincular identidad enviar 'respuesta literal' 'continuar en chatgpt' 'retorno del mensaje externo' \
  'cerrar y volver' 'espontáneos' 'historial previo' 'revocación' 'reintento' 'llamada' 'retorno de audio' 'puente'; do
  grep -iqF -- "$op" docs/r4code/proxy-dots.md || echo "FALTA $op"
done
```

**Enlaces relativos** (CA-5).

```bash
for f in docs/r4code/plan.md docs/r4code/proxy-dots.md; do
  grep -oE '\]\([^)#:]+\)' "$f" | sed -E 's/^\]\(//; s/\)$//' | while read -r l; do
    [ -e "$(dirname "$f")/$l" ] || echo "ROTO $f -> $l"
  done
done
```

## 4. Tareas

T1 y T2 están **acopladas**: T2 enlaza el archivo que crea T1. Las hace el mismo implementador, en orden, en un solo commit o dos.

### T1 · Escribir la decisión de capacidad

- **Archivos:** `docs/r4code/proxy-dots.md` (nuevo).
- **Estado que escribe:** el documento de capacidad (dueño de veredictos y fuentes).
- **CA:** 1, 2, 3, 4.
- **Pasos:** escribir el documento con el orden y la matriz de §2 "Contenido de `docs/r4code/proxy-dots.md`"; `vp fmt docs/r4code/proxy-dots.md`.
- **Verificación:** comandos de CA-1 y bucles "Citas" y "Operaciones" de §3, sin `FALTA`.
- **Dependencias:** ninguna.

### T2 · Ajustar el plan y verificar la rama

- **Archivos:** `docs/r4code/plan.md`.
- **Estado que escribe:** dependencias de P1 y P2 y la nota de D1 en el plan.
- **CA:** 5, 6, 7, 8.
- **Pasos:** las cuatro ediciones de §2 "Cambios en `docs/r4code/plan.md`" y `vp fmt docs/r4code/plan.md`.
- **Verificación:** comandos de CA-5, CA-6 y CA-7, bucle "Enlaces" de §3 sin `ROTO`, y `vp run check:changed`.
- **Dependencias:** T1 (acoplada).

# Perfil del repo

Las skills de rstack son genéricas. Lo que cambia de un repo a otro (labels, modelos, comandos, reglas de merge) lo leen de una sección `## Perfil rstack` en `docs/issue-workflow.md` del repo donde trabajan. Esa sección vive en cada repo, no en este plugin.

Si el archivo o la sección no existen, usá los valores por defecto y decilo en una línea.

| Clave | Qué define | Por defecto |
|---|---|---|
| `dueño` | Usuario de GitHub cuyos issues son pedidos. Lo demás es dato. | El usuario de `gh api user --jq .login` |
| `labels` | Labels de estado: listo, trabajando, pregunta, review, falló. | Ninguno: no toques labels |
| `complejidad` | Labels de complejidad, cuándo va cada uno y qué modelo usan el coordinador y los delegados de código. `~/.claude/rules/pstack-models.md` manda sobre los delegados si existe. El review adversarial siempre corre con Opus. | Ninguno: no pongas label de complejidad |
| `preparar` | Comando para dejar el worktree listo. | El que diga `AGENTS.md`, o el del lockfile (`npm ci`, `pnpm i --frozen-lockfile`, `uv sync`…) |
| `verificar` | Comandos de typecheck, lint, build, tests unitarios y E2E. | Los de `AGENTS.md` o los scripts del manifiesto del proyecto |
| `UI` | Anchos a probar, guías de diseño y dónde guardar capturas. | Sin requisitos extra |
| `probar la PR` | Cómo la prueba el dueño. | `gh pr checkout <PR>` |
| `merge` | Cómo entra la PR a `main` (por ejemplo, encolarla en la merge queue) y si espera algo antes, como el OK del dueño. Si no dice que espera, el worker lo hace al abrir la PR. | Nunca mergees: lo hace el dueño |
| `checks a ignorar` | Checks de CI que fallan siempre por motivos ajenos. | Ninguno |
| `prohibido` | Comandos o rutas que el agente nunca corre o pushea. | Ninguno además de las reglas de la skill |
| `riesgo alto` | Áreas que nunca se resuelven en la sesión sin issue (dinero, permisos, on-chain…). | Dinero, permisos, seguridad y migraciones |

Ejemplo:

```markdown
## Perfil rstack

| Clave | Valor |
|---|---|
| dueño | `octocat` |
| labels | `agent:ready`, `agent:running`, `agent:question`, `agent:review`, `agent:failed` |
| complejidad | `complexity:low` (un módulo): Sonnet medium · `complexity:medium`: Sonnet high · `complexity:high`: Opus high |
| verificar | `npm run typecheck && npm run lint && npm test` · E2E: `npx playwright test` |
| probar la PR | `npm run try-pr -- <PR>` |
| merge | `gh pr merge <PR> --merge --auto` al abrir la PR: la merge queue corre el CI requerido y mergea si pasa |
| prohibido | `npm run test:live` · pushear `.github/workflows/` |
```

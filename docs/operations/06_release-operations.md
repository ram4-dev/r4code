# Release operations

What a deployment of the R4Code server and its clients needs around a release: the upgrade path and its
migrations, restoring from a backup, revoking access, turning a capability off, and going back to the last
compatible client. [Release Runbook](./03_release.md) covers building and publishing the artifacts; the
release manifest in [docs/r4code/release-manifest.json](../r4code/release-manifest.json) records what a
given release actually is.

## What a backup holds

Everything durable lives under the configured home (`$R4CODE_HOME`, the `--base-dir` passed to
`serve`, or `~/.r4code` when neither is set), not only under `userdata`:

| Path                                                                                      | Why it matters                                                                                                                                                                                     |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `userdata/statev2.sqlite`                                                                 | Projects, threads, board posts, decisions, runs, members, bots.                                                                                                                                    |
| `userdata/statev2.sqlite-wal`, `userdata/statev2.sqlite-shm`                              | Committed pages not yet folded into the database file, and the write-ahead log index.                                                                                                              |
| `userdata/settings.json`                                                                  | Provider instances, lab switches, workflow and board settings.                                                                                                                                     |
| `userdata/secrets/`                                                                       | Secret store contents referenced by settings; treat as credentials.                                                                                                                                |
| `userdata/attachments/`, `userdata/themes/`                                               | Files the user uploaded and the environment-wide theme.                                                                                                                                            |
| `userdata/environment-id`                                                                 | The environment's identity, which paired clients and links already hold.                                                                                                                           |
| `workflows/` (or the directory `T3CODE_WORKFLOWS` points at when the server runs with it) | Workflow definitions by name. Without them the restored history is readable but `r4code workflow start <name>` fails with "No workflow named <name> is registered".                                |
| `worktrees/`                                                                              | Checkouts and branches the app created for threads that were never committed or pushed. The projects' own repositories live outside the home and are backed up with them; these worktrees are not. |

Never back up or restore `userdata/server-owner.sqlite` (the write lock that says which process owns the
directory), `userdata/server-runtime.json` (pid, port and origin of a running process), `userdata/logs/`,
`userdata/provider-processes/`, or `userdata/compacted-at-v2/`. They describe a process, not the data. Copy the database
while the server is stopped: a live copy can miss a transaction that the write-ahead log still holds.

Clients keep their own preferences and can be reinstalled freely; nothing on a client is required to
restore a server.

## Upgrade and migration

The server migrates its database at startup, one transaction per migration, in a ledger table named
`effect_sql_migrations`. A run that stops mid-upgrade resumes after the last finished migration instead
of rolling back the whole upgrade, so a restart after a crash is safe.

- **Take a backup first.** Stop the server (quit the app, or on a headless host stop the unit that runs
  `r4code serve` with `r4code service uninstall` when no service is wanted any more), copy `userdata`,
  `workflows/` (or the `T3CODE_WORKFLOWS` directory) and `worktrees/` when there is unpublished work, and
  only then start the new build. Use the home the server actually runs with, not always `~/.r4code`: if
  `R4CODE_HOME` is set or `serve` runs with `--base-dir`, back up that directory.
- **Migrations are forward-only.** There is no down-migration. When an upgrade must be undone, restore the
  backup taken before it; that is why the backup comes first. Never edit or delete rows in
  `effect_sql_migrations` to make an older build start.
- **The ledger can diverge.** A build that starts against a database migrated by a newer build warns that
  recorded migration ids diverge from its own and skips them by id, not by name. The old build can then
  fail on columns it does not know. Restore the backup instead of pointing an older version at a migrated
  database.
- **Rehearse on a copy with `serve --rehearsal`.** Run the new build against a copy of the production
  home in an isolated directory, on a different port, with `--rehearsal`. The server then applies an
  immutable startup policy and re-executes itself as a supervised child under an OS-level sandbox plus
  the Node permission model. Rehearsal runs on Linux only: `bwrap` (bubblewrap) is required and the
  child is launched with `--unshare-all`, `--unshare-user`, `--die-with-parent`, `--cap-drop ALL`,
  `--new-session`, `--disable-userns`, and `--assert-userns-disabled`, an allowlisted set of read-only
  mounts (system `/usr`, `/bin`, `/lib`, `/lib64`, and selected `/etc` files; the rehearsal home; plus
  the node executable, preload, and workspace or entry script needed to run), fresh tmpfs mounts over
  `/tmp`, `/run`, and `/var/tmp`, read-only `/dev` and `/proc`, and writable bind mounts only for the
  copy's `userdata/` and `tmp/` state directories. Extra read-only mount roots are refused when they
  equal, contain, or lie inside the host's real `HOME`, `XDG_RUNTIME_DIR`, `/run`, or `/var`, and any
  allowlisted mount that contains a Unix socket is refused before bubblewrap starts. The host root is
  never mounted, so host Unix sockets (D-Bus, `systemd-run`, Docker, ssh-agent) are not reachable. The
  child environment is allowlisted as well: locale and terminal basics, `PATH=/usr/bin:/bin`,
  `HOME` and `R4CODE_HOME` set to the copy home, and `TMPDIR` set to its `tmp/`; `DBUS_SESSION_BUS_ADDRESS`,
  `SSH_AUTH_SOCK`, cloud credentials, tokens, `T3CODE_*` settings, and every `NODE_*` variable are
  stripped. macOS is not supported for rehearsal in this version: `serve --rehearsal` fails closed with
  a clear error to run rehearsal on Linux; a macOS sandbox is a separate follow-up.

  The child has no route to the host network namespace. Rehearsal is local-only: `serve --rehearsal`
  refuses `--lan`, `T3CODE_LAN`, `--tailscale-serve`, `T3CODE_TAILSCALE_SERVE`, and non-loopback
  `--host` values at startup, and the supervisor proxy listens only on loopback before forwarding to
  the child's abstract Unix listener. The supervisor creates the HTTP/WebSocket listener and passes it
  to the child as inherited file descriptor 3, and before spawning it closes inherited non-close-on-exec
  descriptors so the probe and child receive only fds 0-4; the preload and startup probe fail closed if
  any unexpected non-close-on-exec descriptor is present. The control channel is an unnamed libuv
  stdio pipe socketpair on inherited fd 4, not a named listener, so no control socket name appears in
  `/proc/net/unix`. Writes outside
  `userdata/` and `tmp/` (including the rest of the copy home, repositories, and host paths) fail at the
  OS boundary, and preload guards remain as defense in depth: child processes, worker threads, native
  addons, WASI, FFI, inspector and VFS are denied; sqlite native classes, raw UDP/TCP handles, and
  dangerous SQLite pragmas are refused; net.Server.listen is restricted to inherited fd 3; outbound
  network (including loopback, DNS and Unix sockets) is denied except the inherited listener and
  control fds; and only a single-verb hardened read-only git helper can spawn through the supervisor.
  Before serving, a startup probe runs plain Node inside the same OS sandbox and with the same
  read-only mounts as the child, and must fail to write outside the home, fail to connect to an
  outside TCP listener, and fail to connect to a Unix socket the supervisor created on the host
  outside the home, while still writing inside `userdata/`/`tmp/` and listening on a Unix socket. The
  probe also rejects extra open inherited descriptors and verifies nested user-namespace creation is
  disabled. If bubblewrap is unavailable, or the probe fails or times out, `serve --rehearsal` fails
  closed with a clear error. Rehearsal requires Node 25 or newer (the repo
  builds with Node 26) and refuses single-executable packaging, direct launches without the exact
  permission flags, Linux OS sandbox marker, inherited listener and control fds, and preload, and
  `NODE_*` variables; the supervisor strips every `NODE_*` variable from the child. The E2E CI job
  installs bubblewrap when the runner lacks it and lifts Ubuntu 24.04's AppArmor restriction on
  unprivileged user namespaces; the rehearsal E2E startup probe confirms confinement on the runner. A
  host without bubblewrap or a working user-namespace sandbox cannot run rehearsal mode and must use
  the neutralisation fallback below instead.

  ```sh
  SRC=/path/to/configured-home   # $R4CODE_HOME, --base-dir or ~/.r4code
  REH=/var/tmp/r4code-rehearsal
  rm -rf "$REH" && mkdir -p "$REH/userdata"
  cp -a "$SRC/userdata/." "$REH/userdata/"
  rm -rf "$REH/userdata/secrets" "$REH/userdata/server-owner.sqlite" \
    "$REH/userdata/server-runtime.json" "$REH/userdata/logs" "$REH/userdata/provider-processes"
  cp -a "$SRC/workflows" "$REH/workflows" 2>/dev/null || true
  mkdir -p "$REH/repos"
  cp -a /path/to/repo "$REH/repos/repo"   # copy each repository to inspect, outside userdata/ and tmp/
  R4CODE_HOME="$REH" r4code project add "$REH/repos/repo" --base-dir "$REH"  # register the copy; do not edit the DB by hand
  ```

  Copied projects from the production database still point at production working directories and fail
  closed in rehearsal; register the copied repositories as new projects with `r4code project add` on
  the copied home instead of editing the database. Do not add directories under `$REH/userdata` or
  `$REH/tmp`: those are the only directories the sandboxed child can write.

  `cp -a` preserves symlinks from the production home and copied repositories. Rehearsal mode resolves every path component
  without following a symlink that leaves the copy, including dangling links, and refuses writes
  through them. It also rejects git config origins or includes that resolve inside the copy's
  writable `userdata/` or `tmp/` state directories, and symlinks in a copied repository's git dir
  (such as `.git/config`, `.git/info/attributes`, `.git/hooks`, or any other file git reads) that
  resolve into those directories or outside `$REH`. Before starting, remove or retarget any link
  outside `$REH` and any link outside `userdata/` and `tmp/` whose target resolves inside them:

  ```sh
  outside=0
  while IFS= read -r link; do
    [ -n "$link" ] || continue
    target=$(realpath -m "$link")
    in_writable_source=0
    case "$link" in
      "$REH/userdata" | "$REH/userdata"/* | "$REH/tmp" | "$REH/tmp"/*) in_writable_source=1 ;;
    esac
    case "$target" in
      "$REH/userdata" | "$REH/userdata"/* | "$REH/tmp" | "$REH/tmp"/*)
        if [ "$in_writable_source" -eq 0 ]; then
          echo "symlink into rehearsal writable state dir: $link -> $target" >&2
          outside=1
        fi
        ;;
      "$REH" | "$REH"/*) ;;
      *)
        echo "symlink outside rehearsal copy: $link -> $target" >&2
        outside=1
        ;;
    esac
  done < <(find "$REH" -type l)
  [ "$outside" -eq 0 ] || exit 1
  ```

  With `--rehearsal`, do not edit the copied settings or database to neutralise it. Provider probes and
  overrides, workflows, bots, scheduled tasks, GitHub recipes, webhook and hook routes, relay-held hooks,
  settlement sweeps and settle scripts, checkpoint capture and rollback, storage cleanup, auto-pull,
  periodic git fetch, analytics and telemetry identity are all suppressed even when copied rows or
  settings enable them. Pending provider, checkpoint, settle-script, scheduled-webhook, recipe and bot
  rows stay untouched. Hook deliveries answer `403` with `rehearsal_mode`. The only writes that proceed
  are inside the copy's `userdata/` and `tmp/` state directories, including SQLite opens there;
  ATTACH/DETACH, `VACUUM INTO`, extension loading, `PRAGMA temp_store_directory`/`data_store_directory`,
  and the wrapped SQLite native class or its prototype escapes fail. The git helper only reads repositories whose cwd, git dir,
  common dir, and worktree resolve inside the copy's home and outside those child-writable state
  directories, so projects whose working directories are production paths fail closed instead of
  running production repository config or touching their index. Over IPC the sandboxed server sends
  only typed read-only operations (subcommand, structured options, revisions, paths, and an optional
  grep pattern); the supervisor validates them against per-subcommand specs and a fixed format
  allowlist without signature placeholders, rebuilds argv itself, separates revisions with
  `--end-of-options` and paths with `--`, and keeps `--output` and unknown options inexpressible.
  Before running git it checks that the repository is not writable by the sandboxed child and fails
  closed if it cannot confirm that or resolve the layout; it rejects git dir symlinks into
  child-writable state directories or outside the home, resolves physically component by component
  (without lexical `..` collapsing across symlinks) every config origin, `include.path`,
  `includeIf.*.path`, `core.attributesFile`, `core.excludesFile`, `core.hooksPath`, and every entry of
  `objects/info/alternates`, recursively through nested alternates with physical canonicalization at
  each level and a bounded depth, refusing anything outside the home, inside child-writable state
  directories, dangling, or of the wrong type; pins an absolute git executable without a PATH lookup
  per command, pins `GIT_DIR` and `GIT_WORK_TREE` to the checked paths, refuses filter enumeration or
  index lookup errors and output limits, and runs `diff`-family commands against a temporary index
  copy inside the home so the repository index is never rewritten. The preload guard adds a second layer before the OS boundary: it opens writable files with
  `O_NOFOLLOW` through tracked descriptors, runs path-based mutating `fs` calls synchronously before
  their callback or promise settles, refuses symlink creation, directory and symlink renames, hard
  links to symlinks or directories, `cp` copies whose source tree contains a symlink, and
  `process.kill`, `process._kill`, `process._debugProcess`, `process.execve`, `os.setPriority`, and
  `fs.mkstemp`/`fs.mkstempSync` where present. It also hides the native `node:sqlite` classes behind a
  `Reflect.construct` wrapper (rewriting prototype constructors so the original class is unreachable)
  with ATTACH/DETACH and temp-store pragmas denied, replaces the dgram `Socket` constructor, restricts
  `net.Server.listen` to inherited fd 3 (all path, TCP, and other-fd listeners are refused), rejects a
  missing or non-Linux OS sandbox marker or wrong inherited fd env early, and hides raw listener handles
  behind a guard. A test pins the Node 26 function inventory of `process`, `os`, `fs`, and
  `fs.promises` so a new primitive fails the suite until it is classified. The OS sandbox is mandatory
  because userland patching alone is not a reliable boundary: RCOD-148 recovered the native sqlite
  class through prototypes, reached raw dgram UDP and TCP handles past preload patches, and used
  SQLite pragmas to touch files outside the grants. A read-only mount of the host root was also
  rejected because it left every host Unix socket connectable. Making bubblewrap mandatory on Linux
  costs a system dependency (installed on rehearsal hosts and the E2E runner) and may refuse rehearsal
  on hosts with user namespaces disabled or blocked by AppArmor. The startup write, network, and Unix
  socket probe verifies that confinement is real and fails closed instead of booting unconfined.
  macOS fails closed with a clear unsupported error in this version; no sandbox-exec profile ships and
  the macOS sandbox is a follow-up.

  The neutralisation script below remains as the documented fallback for hosts that cannot run
  `--rehearsal`, and for the disposable copy in [restore step 6](#restore-from-a-backup) that must start
  without it to execute a workflow definition. Use it only on a copy that is not started with
  `--rehearsal`.

  Without `--rehearsal`, neutralise what the copy could do on startup, in its settings and database. A
  copy of production keeps absolute paths that point at the production checkout and its repositories,
  so removing remote credentials is not enough: the copy must not run settle scripts, worktree cleanup,
  auto-settlement, checkpoint captures, auto-pull, provider turns, scheduled tasks or workflows. In
  `$REH/userdata/settings.json` this turns off workflows and every provider instance, lists `codex`
  and `claudeAgent` explicitly with `enabled: false` (unconfigured defaults would otherwise be
  enabled), sets `defaultAutoPull: false` and clears `projectAutoPullOverrides`, and in every project
  override deletes `providerInstances` (an override could re-enable a disabled provider), sets
  `defaultAutoPull: false`, sets `worktreeCleanup` to `{ "mode": "off" }`, sets
  `sidebarAutoSettleOnMerge: false` and `sidebarAutoSettleAfterDays: null`, and empties the project
  scripts (`defaultProjectScripts: []`); at the top level it also sets `worktreeCleanup` to
  `{ "mode": "off" }`, clears the `storageCleanup` worktree retention rules, sets
  `sidebarAutoSettleOnMerge: false` and `sidebarAutoSettleAfterDays: null`, and empties the project
  scripts (`defaultProjectScripts: []`, `projectSettingsFolded: true`). In the copy's database it
  disables scheduled tasks, removes the GitHub recipe permissions, retires GitHub versions in
  `queued`, `running` or `publishing`, clears `scheduled_task_webhook_pending` and
  `pending_settle_scripts` (a settle script queued before the stop would otherwise run in a production
  worktree), deletes `checkpoint.capture` effects from `orchestration_v2_effect_outbox` (they would
  write git refs in a production worktree), clears every project's `auto_pull`, and empties each
  project's stored `scripts_json`:

  ```sh
  REH="$REH" node - <<'JS'
  const fs = require("node:fs");
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(`${process.env.REH}/userdata/statev2.sqlite`);
  const projectIds = db.prepare("SELECT project_id FROM projection_projects").all();
  db.exec(`
    UPDATE scheduled_tasks SET enabled = 0, next_run_at = NULL;
    UPDATE scheduled_tasks
      SET github_json = json_set(
        github_json,
        '$.permissions.readPullRequest', json('false'),
        '$.permissions.publishReview', json('false'),
        '$.permissions.createIssue', json('false')
      )
      WHERE github_json IS NOT NULL;
    UPDATE scheduled_task_github_versions
      SET state = 'failed', error = 'rehearsal copy: not published'
      WHERE state IN ('queued', 'running', 'publishing');
    DELETE FROM scheduled_task_webhook_pending;
    DELETE FROM pending_settle_scripts;
    DELETE FROM orchestration_v2_effect_outbox WHERE effect_type = 'checkpoint.capture';
    UPDATE projection_projects SET auto_pull = 0, scripts_json = '[]';
  `);
  db.close();
  const settingsPath = `${process.env.REH}/userdata/settings.json`;
  const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
  settings.workflowsEnabled = false;
  settings.providerInstances ??= {};
  for (const instance of Object.values(settings.providerInstances)) {
    instance.enabled = false;
  }
  for (const id of ["codex", "claudeAgent"]) {
    settings.providerInstances[id] ??= { driver: id, enabled: false };
  }
  settings.defaultAutoPull = false;
  settings.projectAutoPullOverrides = {};
  settings.worktreeCleanup = { mode: "off" };
  settings.storageCleanup = {
    worktreeKeepWhen: "uncommitted-changes",
    worktreeAfterDays: null,
    worktreeSettledAfterDays: null,
    worktreeOnMerge: false,
    worktreeOnDelete: false,
    worktreeUnchanged: false,
    browserArtifactsAfterDays: null,
    logsAfterDays: null,
  };
  settings.sidebarAutoSettleOnMerge = false;
  settings.sidebarAutoSettleAfterDays = null;
  settings.projectSettingsFolded = true;
  settings.defaultProjectScripts = [];
  settings.projectScriptOverrides = {};
  settings.projectSettingsOverrides ??= {};
  const projects = new Set([
    ...projectIds.map((row) => row.project_id),
    ...Object.keys(settings.projectSettingsOverrides),
  ]);
  for (const projectId of projects) {
    const entry = (settings.projectSettingsOverrides[projectId] ??= {});
    delete entry.providerInstances;
    entry.defaultAutoPull = false;
    entry.worktreeCleanup = { mode: "off" };
    entry.sidebarAutoSettleOnMerge = false;
    entry.sidebarAutoSettleAfterDays = null;
    entry.defaultProjectScripts = [];
  }
  fs.writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
  JS
  ```

  With this step a recipe that had `createIssue: true` on a `queued` version, or a delivery row left
  `dispatching` or `failed` in `scheduled_task_webhook_pending`, stays `failed` with `rehearsal copy:
  not published`: no run starts and nothing is sent to GitHub. A settle script queued before the stop
  does not run in production, worktree cleanup has no retention rule to apply, auto-settlement cannot
  settle or clean up production threads, pending checkpoint captures do not touch production git refs,
  projects do not auto-pull, project overrides cannot re-enable a provider, and the unconfigured
  `codex` and `claudeAgent` defaults are listed as disabled, so in this version no workflow or
  provider turn starts. This is a best-effort neutralisation of the startup paths this runbook knows
  in the copy's data and settings, not a sandbox: a future startup worker or an unlisted provider
  default could still act on production. `serve --rehearsal` above is the robust mode; this script
  remains the documented fallback for hosts that cannot run rehearsal and for the restore step 6 copy
  that must execute a workflow definition. Stopping the server and retrying is safe, because the
  settings and SQL above can be run again before the next start.

  Start the copy with `--rehearsal` and a minimal explicit environment (`env -i` with only `PATH`, the
  scratch `HOME` and `GH_CONFIG_DIR`, and `R4CODE_HOME`) so no secrets or operator variables are
  inherited. The first line
  stops the block if `REH` is not set, so `--base-dir` can never fall back to an empty default home:

  ```sh
  : "${REH:?set REH to the rehearsal copy directory}"
  REH_HOME=$(mktemp -d /var/tmp/r4code-rehearsal-home.XXXXXX)
  env -i PATH="$PATH" HOME="$REH_HOME" GH_CONFIG_DIR="$REH_HOME/.config/gh" \
    R4CODE_HOME="$REH" r4code serve --rehearsal --base-dir "$REH" --port 4999 --no-browser
  ```

  When using the neutralisation fallback above instead, run the same command without `--rehearsal`.

  Check the copy with read-only client commands (`r4code board read`, `r4code thread show`, and `r4code
  workflow list` for run history), the web client, or MCP `t3_environment_read`, which reports
  `rehearsal: true` only in this mode. While it runs, the copy's log and database must show no
  `publishing` version left behind, no provider process spawned, no settle marker in a production
  worktree and no attempt to reach GitHub. Do not open thread worktrees or post to the board from the
  copy: the projects' working directories are the production paths. Never start a second server on the
  live home: the ownership lock refuses it.

- **Tell paired clients apart from old data.** A client built before the migration keeps working only while
  the protocol it speaks is the one the new server serves. See [rollback](#roll-back-to-the-last-compatible-release).

## Restore from a backup

Use the home the server actually runs with (`$R4CODE_HOME`, the `--base-dir` given to `serve`, or
`~/.r4code`): call it `$HOME_DIR` below.

1. Stop the server so nothing writes to the home.
2. Move the current directories aside instead of deleting them:
   `mv "$HOME_DIR/userdata" "$HOME_DIR/userdata.before-restore"`, and likewise `workflows` and `worktrees`
   when the backup holds them.
3. Copy the backup into place and keep its owner and mode: `cp -a <backup>/userdata "$HOME_DIR/userdata"`,
   `cp -a <backup>/workflows "$HOME_DIR/workflows"` (or into the directory `T3CODE_WORKFLOWS` points at),
   and `cp -a <backup>/worktrees "$HOME_DIR/worktrees"` when it was backed up. The directories must stay
   `0700` with secrets readable only by the owning user. Restoring only `userdata` brings back the
   history without the workflow definitions: `r4code workflow start <name>` then fails with "No workflow
   named <name> is registered".
4. Reconcile revocations made after the backup. An older copy still holds the sessions, pairing links,
   project grants and T3 Connect device approvals that were valid at backup time, so a member removed, a
   session revoked or a Connect device revoked after the backup exists again in it; with automatic
   device approval a revoked Connect device can reconnect without anyone asking. Before reopening
   access, list what the backup holds (`r4code auth connect-device list`, `r4code auth pairing list`,
   `r4code auth session list` and each project's members) and revoke again everything revoked since the
   backup. If that list cannot be reconstructed, require device approval and revoke every Connect
   device and session before pairing clients again.
5. Start the server with the version that matches the backup's schema, or a newer one that migrates it.
6. Verify that the definitions load, not only that history reads. `r4code workflow list` only lists runs;
   to prove a definition is registered, start it on a separate disposable copy of the restored home
   that is not started with `--rehearsal` (rehearsal mode refuses workflow execution). Before starting
   that copy, run the SQL and settings neutralisation script from
   [Upgrade and migration](#upgrade-and-migration) against it. That script disables scheduled tasks,
   retires GitHub recipe versions in `queued`, `running` or `publishing`, clears
   `scheduled_task_webhook_pending`, `pending_settle_scripts` and `checkpoint.capture` effects, clears
   every project's `auto_pull` and `scripts_json`, and disables every provider instance and project
   provider override, `defaultAutoPull`, worktree cleanup and auto-settlement. Then set
   `"workflowsEnabled": true` only in that copy and start it with an empty scratch `HOME` and no
   credentials or network; if the copy preserves symlinks, apply the symlink check from
   [Upgrade and migration](#upgrade-and-migration) to that copy too. Then
   `r4code workflow start <name> --input '<json>' --key restore-check-1 --json` must create a run;
   cancel it (`r4code workflow cancel <run-id>`) and stop that copy's server when done. Do not run a
   definition on the live restored deployment unless you know its first steps only ask. After
   restoring only `userdata`, that command exits 1 with `No workflow named <name> is registered`. Then
   run `r4code doctor`, sign in from one paired client, and check that projects, board posts, open
   decisions and bot runs are the ones the backup held.
7. Re-pair anything the backup predates. Sessions, pairing links and project-member grants that were
   created after the backup do not exist there, so those clients must pair again.

Restoring an older backup discards every event recorded after it: board posts, answers, run outcomes and
memberships. Announce the cutoff before restoring, and keep the moved-aside directories until the restored
deployment has been checked.

## Revoke access

Revocation is per identity, and each kind has its own command. All of them take effect for new work
immediately and for an already-connected client at its next request; a revoked session also loses access
on reconnect and stops receiving its open subscriptions.

| What                  | Command                                                       | Also in the app             |
| --------------------- | ------------------------------------------------------------- | --------------------------- |
| One-time pairing link | `r4code auth pairing list`, `r4code auth pairing revoke <id>` | Settings → Sharing & access |
| Bearer session        | `r4code auth session list`, `r4code auth session revoke <id>` | Settings → Sharing & access |
| T3 Connect device     | `r4code auth connect-device revoke <code>`                    | Settings → Sharing & access |
| Project member        | remove the member from the project                            | Settings → project members  |
| Native bot            | pause it (queued mentions wait) or archive it (queue dropped) | Settings → Bots             |
| Linked environment    | `r4code environment unlink <id>`                              | Settings → Environments     |
| MCP OAuth client      | revoke the client grant                                       | Settings → MCP & plugins    |

Check a revocation by retrying the action it protected: the retry must be refused, not silently
succeed. Removing a project member takes away their board access, their ability to wake agents and their
ability to answer decisions; it does not delete posts they already made.

## Disable a capability

Three independent layers can turn work off, from narrowest to broadest:

- **A bot or a project.** Pausing a native bot keeps its mentions queued instead of starting runs, and
  archiving it drops the queue. Deleting a project removes its board and its bots with it.
- **The environment's settings.** The lab switches in `$R4CODE_HOME/userdata/settings.json` (or
  Settings → Labs) gate features without touching data: `workflowsEnabled` pauses running workflow runs and
  resumes them when re-enabled, `guestSharingEnabled`, `linkedEnvironmentsEnabled`, `mcpGatewayEnabled`,
  `promptSuggestionsEnabled`. A provider instance set to `"enabled": false` keeps its threads but routes no
  new turn to it.
- **A managed policy.** A `policy.json` limits apply to every client of the machine and load at startup:
  `limits.webhookTasks: false` refuses new webhook runs (the tasks stay manageable), `limits.clients`
  narrows which client kinds may connect (`desktop`, `local-browser`, `remote`), `limits.connect: false`
  turns T3 Connect off and unlinks the machine, and `limits.providers.allowedDrivers` restricts drivers.
  Validate with `r4code policy check <file>`, deploy, restart, then `r4code policy show`.

Disabling a capability never deletes the data it produced. Re-enabling resumes from what is stored: paused
workflow runs resume, queued bot mentions run, and a project member who regains a role sees the history
again.

## Roll back to the last compatible release

Every release's manifest records the server version, the orchestration protocol version, the database
migration the release creates, and the last client build that works against it. Read
[docs/r4code/release-manifest.json](../r4code/release-manifest.json) for the release being deployed.

Server rollback, in order:

1. Stop the server.
2. Restore the backup taken before the upgrade: `userdata` and the `workflows/` directory (or the
   `T3CODE_WORKFLOWS` directory), plus `worktrees/` when it was backed up. Restoring only `userdata` drops
   the workflow definitions. The migrated database cannot serve the older build: its schema is newer than
   the code.
3. Install the previous version with `r4code update <version> --allow-downgrade`, then start the server (or
   let the service restart) and check the version it reports.
4. Verify with `r4code doctor`, then prove the backed-up definitions start on a copy of the restored
   home with external effects off and `"workflowsEnabled": true` only in that copy (the check in
   [restore step 6](#restore-from-a-backup)):
   `r4code workflow start <name> --input '<json>' --key rollback-check-1 --json` must create a run, which
   you cancel afterwards. Pair one client to confirm the project, board and open decisions are the
   backed-up ones.

Client rollback has one rule: keep every client at or above the manifest's `lastCompatibleClient`. A client
states its orchestration protocol version when it connects, and the server refuses a different one with
`orchestration_protocol_incompatible` instead of serving frames the client cannot decode. That covers the
desktop app, the mobile apps and a hosted web deployment that was built before the server it points at.
The web build the server serves itself ships with the server, so it always matches. Roll a desktop or
mobile client forward with its own updater; there is no downgrade path for a mobile install, which is why
the manifest names the last client build that is safe before the release changes the protocol.

After a rollback, check the restored deployment with `r4code doctor`, open a project and its board from
a paired client, and confirm that any open decision is visible. Do not answer a real open decision as a
test of the rollback: answering it changes real work. Check that the backed-up workflow definitions
start on a copy of the restored home, as in [restore step 6](#restore-from-a-backup). The
[walkthrough](#release-checklist) proves the whole flow end to end with
simulated GitHub deliveries, a native bot on the replay harness and decisions answered by a second
session, but it runs in its own new home against the build, not against the restored installation.

## Release checklist

For each release that changes the server, in this order:

1. Start trunk from a fresh home (empty board) with a project and keep its server running on a local
   port (`node apps/server/dist/bin.mjs serve --base-dir <trunk-home> --port <trunk-port> --no-browser`).
2. Take a backup of the deployment home's `userdata`, `workflows/` (or the `T3CODE_WORKFLOWS` directory)
   and `worktrees/` when there is unpublished work, and rehearse the upgrade on a copy with
   `serve --rehearsal` as described under [Upgrade and migration](#upgrade-and-migration).
3. Start the release the same way from its own fresh home on another local port and compare both live
   servers:
   `node scripts/release-load.ts --origin <release-origin> --home <release-home> --project <release-id> --baseline-origin <trunk-origin> --baseline-home <trunk-home> --baseline-project <trunk-id> --report load-compare.json`.
   Each `--origin` must equal the local origin that the matching home's `userdata/server-runtime.json`
   holds; the script refuses to send an issued session anywhere else. Both sides use the same
   `--requests`, `--concurrency` and `--repeat`. The script measures both servers in the same round: for
   each operation it pairs one request to each side, alternating which server goes first on every
   request, discards a warmup round, and pools three rounds per side. Any error stops the release. It
   also stops when the paired total p95 of all operations is at least 3 ms and more than 20% above
   trunk's. Per-operation p95 values are printed, and an operation over that threshold is reported as a
   note, not a gate. A saved report from an earlier single-server run can still be passed with
   `--baseline <report.json>`: its parameters must match and its sequential numbers are advisory only,
   because they depend on machine state and on which run went first.
4. Run the walkthrough on the deployable server:
   `node scripts/release-walkthrough.ts --entry apps/server/dist/bin.mjs --report walkthrough.json`.
   It creates a new temporary home, starts its own server there and removes the home at the end, so it
   never touches the deployment's `~/.r4code`. `--home` only names a directory that does not exist yet:
   the script creates it exclusively and refuses any existing directory, even an empty one. The
   walkthrough fails unless one chain holds end to end: the simulated GitHub delivery binds PR 12's head
   to the review thread without publishing, the board mention carries that review into the bot thread,
   the workflow question names that PR and SHA, and a second WebSocket session answers both the first
   and the post-restart question with matching answer receipts and results.
5. Fill `docs/r4code/release-manifest.json` with the SHA that was deployed, the version, the migration,
   the last compatible client and every capability the release includes, and run
   `node scripts/release-manifest.ts --check` on that commit. The check fails when a delivery stage in
   `docs/r4code/plan.md` is missing from `capabilities` (every stage except the research rows V1, G1, D1,
   P1, P2 and R1 itself), when a capability SHA is not an ancestor of HEAD, or when the version,
   protocol, migration or evidence paths disagree with the checkout.
6. Record in the release notes what the manifest and the two reports say.

The paired comparison alternates which server runs first on each request, discards a warmup round and
pools three rounds per side, so it does not depend on which server started first or on one noisy round.
The gate is the combined p95 of all operations: it fails when the candidate's is at least 3 ms and more
than 20% above the baseline's. Both builds must start from the same state: the board grows as the load
posts to it, and a board that already has posts reads and writes measurably slower. That is why each
side gets a fresh home with the same project shape, `--requests`, `--concurrency` and `--repeat`.

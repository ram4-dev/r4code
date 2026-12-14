# Release operations

What a deployment of the R4Code server and its clients needs around a release: the upgrade path and its
migrations, restoring from a backup, revoking access, turning a capability off, and going back to the last
compatible client. [Release Runbook](./03_release.md) covers building and publishing the artifacts; the
release manifest in [docs/r4code/release-manifest.json](../r4code/release-manifest.json) records what a
given release actually is.

## What a backup holds

Everything durable lives under `$R4CODE_HOME/userdata` (default `~/.r4code/userdata`):

| Path                      | Why it matters                                                           |
| ------------------------- | ------------------------------------------------------------------------ |
| `statev2.sqlite`          | Projects, threads, board posts, decisions, runs, members, bots.          |
| `statev2.sqlite-wal`      | Committed pages not yet folded into the database file.                   |
| `statev2.sqlite-shm`      | Shared-memory index for the write-ahead log; copy it or open cleanly.    |
| `settings.json`           | Provider instances, lab switches, workflow and board settings.           |
| `secrets/`                | Secret store contents referenced by settings; treat as credentials.      |
| `attachments/`, `themes/` | Files the user uploaded and the environment-wide theme.                  |
| `environment-id`          | The environment's identity, which paired clients and links already hold. |

Never back up or restore `server-owner.sqlite` (the write lock that says which process owns the
directory), `server-runtime.json` (pid, port and origin of a running process), `logs/`,
`provider-processes/`, or `compacted-at-v2/`. They describe a process, not the data. Copy the database
while the server is stopped: a live copy can miss a transaction that the write-ahead log still holds.

Clients keep their own preferences and can be reinstalled freely; nothing on a client is required to
restore a server.

## Upgrade and migration

The server migrates its database at startup, one transaction per migration, in a ledger table named
`effect_sql_migrations`. A run that stops mid-upgrade resumes after the last finished migration instead
of rolling back the whole upgrade, so a restart after a crash is safe.

- **Take a backup first.** Stop the server (quit the app, or on a headless host stop the unit that runs
  `r4code serve` with `r4code service uninstall` when no service is wanted any more), copy `userdata`, and
  only then start the new build.
- **Migrations are forward-only.** There is no down-migration. When an upgrade must be undone, restore the
  backup taken before it; that is why the backup comes first. Never edit or delete rows in
  `effect_sql_migrations` to make an older build start.
- **The ledger can diverge.** A build that starts against a database migrated by a newer build warns that
  recorded migration ids diverge from its own and skips them by id, not by name. The old build can then
  fail on columns it does not know. Restore the backup instead of pointing an older version at a migrated
  database.
- **Rehearse on a copy.** Run the new build against a copy of the production `userdata` in an isolated
  home, using a different port, before touching the deployment:

  ```sh
  R4CODE_HOME=/var/tmp/r4code-rehearsal r4code serve --base-dir /var/tmp/r4code-rehearsal --port 4999
  ```

  Check the copy with the read-only client commands (`r4code board read`, `r4code thread show`) or the
  web client, then stop it. Do not point the [walkthrough](#release-checklist) at the copy or at a live
  home: the walkthrough writes `settings.json` and creates a project, a bot, a task and board posts, so
  it always runs in its own new home and refuses one that already has `userdata/settings.json` or a
  server runtime. Never start a second server on the live home: the ownership lock refuses it.

- **Tell paired clients apart from old data.** A client built before the migration keeps working only while
  the protocol it speaks is the one the new server serves. See [rollback](#roll-back-to-the-last-compatible-release).

## Restore from a backup

1. Stop the server so nothing writes to `userdata`.
2. Move the current directory aside instead of deleting it: `mv ~/.r4code/userdata ~/.r4code/userdata.before-restore`.
3. Copy the backup into place and keep its owner and mode: `cp -a <backup> ~/.r4code/userdata`. The
   directory must stay `0700` with secrets readable only by the owning user.
4. Start the server with the version that matches the backup's schema, or a newer one that migrates it.
5. Verify: `r4code doctor`, sign in from one paired client, and check that projects, board posts, open
   decisions and bot runs are the ones the backup held.
6. Re-pair anything the backup predates. Sessions, pairing links and project-member grants that were
   created after the backup do not exist there, so those clients must pair again.

Restoring an older backup discards every event recorded after it: board posts, answers, run outcomes and
memberships. Announce the cutoff before restoring, and keep the moved-aside directory until the restored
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
2. Restore the `userdata` backup taken before the upgrade. The migrated database cannot serve the older
   build: its schema is newer than the code.
3. Install the previous version with `r4code update <version> --allow-downgrade`, then start the server (or
   let the service restart) and check the version it reports.
4. Verify with `r4code doctor`, then pair one client and confirm the project, board and open decisions are
   the backed-up ones.

Client rollback has one rule: keep every client at or above the manifest's `lastCompatibleClient`. A client
states its orchestration protocol version when it connects, and the server refuses a different one with
`orchestration_protocol_incompatible` instead of serving frames the client cannot decode. That covers the
desktop app, the mobile apps and a hosted web deployment that was built before the server it points at.
The web build the server serves itself ships with the server, so it always matches. Roll a desktop or
mobile client forward with its own updater; there is no downgrade path for a mobile install, which is why
the manifest names the last client build that is safe before the release changes the protocol.

After a rollback, check the restored deployment with `r4code doctor`, open a project and its board from
a paired client, and answer an open decision if there is one. The [walkthrough](#release-checklist)
proves the same flow end to end with simulated GitHub deliveries, a native bot on the replay harness and
an answered decision, but it runs in its own new home against the build, not against the restored
installation.

## Release checklist

For each release that changes the server, in this order:

1. Start trunk from a fresh home (empty board) with a project, and measure it:
   `node scripts/release-load.ts --origin <trunk> --home <trunk-home> --project <id> --report load-trunk.json`.
2. Take a backup of the deployment's `userdata` and rehearse the upgrade on a copy.
3. Start the release the same way from its own fresh home and compare:
   `node scripts/release-load.ts --origin <release> --home <release-home> --project <id> --baseline load-trunk.json --report load-release.json`.
   A median p95 above trunk's by more than 20% and more than 3 ms on an existing operation, or any error,
   stops the release.
4. Run the walkthrough on the deployable server:
   `node scripts/release-walkthrough.ts --entry apps/server/dist/bin.mjs --report walkthrough.json`.
   It creates a new temporary home, starts its own server there and removes the home at the end, so it
   never touches the deployment's `~/.r4code`; `--home` only names a new directory to create or keep.
5. Fill `docs/r4code/release-manifest.json` with the SHA that was deployed, the version, the migration and
   the last compatible client, and run `node scripts/release-manifest.ts --check` on that commit.
6. Record in the release notes what the manifest and the two reports say.

The measurement runs three rounds per operation and reports the median, because a single round's p95 moves
by more than the 20% budget. Both builds must start from the same state: the board grows as the load posts
to it, and a board that already has posts reads and writes measurably slower. That is why each side gets a
fresh home, the same `--requests` and `--concurrency`, and the same project shape.

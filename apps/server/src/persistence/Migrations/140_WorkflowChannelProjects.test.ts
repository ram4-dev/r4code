import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("140_WorkflowChannelProjects", (it) => {
  it.effect(
    "binds only channels with project waits, records conflicts, and keeps existing waits and mail",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 139 });
        for (const [memberId, projectId, role] of [
          ["m1", "p1", "editor"],
          ["m2", "p1", "editor"],
          ["m2", "p2", "editor"],
          ["m3", "p1", "viewer"],
          ["m4", "p2", "editor"],
        ] as const) {
          yield* sql`
            INSERT OR IGNORE INTO auth_members (member_id, name, created_at)
            VALUES (${memberId}, ${memberId}, '2026-01-01T00:00:00.000Z')
          `;
          yield* sql`
            INSERT INTO auth_member_projects (member_id, project_id, role)
            VALUES (${memberId}, ${projectId}, ${role})
          `;
        }
        const run = (runId: string, subjectJson: string | null) => sql`
          INSERT INTO workflow_runs (
            run_id, workflow, version, engine_tag, idempotency_key, title, status,
            started_at, updated_at, subject_json
          ) VALUES (
            ${runId}, 'w', 1, 'tag', ${runId}, '', 'waiting',
            '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', ${subjectJson}
          )
        `;
        const subject = (projectId: string) =>
          JSON.stringify({
            kind: "issue",
            key: `issue-${projectId}`,
            address: { projectId, tracker: "github", scope: "me/app", key: projectId },
            title: "",
            url: null,
          });
        yield* run("r-p1", subject("p1"));
        yield* run("r-p2", subject("p2"));
        yield* run("r-none", null);
        const wait = (runId: string, name: string, workflow: string, key: string) => sql`
          INSERT INTO workflow_waits (
            run_id, name, workflow, token, key, schema_json, opened_at
          ) VALUES (
            ${runId}, ${name}, ${workflow}, ${name}, ${key}, '{}',
            '2026-01-01T00:00:00.000Z'
          )
        `;
        yield* wait("r-p1", "one", "w", "one");
        yield* wait("r-p1", "shared-p1", "w", "shared");
        yield* wait("r-p2", "shared-p2", "w", "shared");
        yield* wait("r-none", "none", "w", "none");
        yield* wait("r-p1", "mail-wait", "w", "mixed");
        const mail = (
          signalId: string,
          address: string,
          senderJson: string | null,
          expiresAt = "9999-12-31T23:59:59.999Z",
        ) => sql`
          INSERT INTO workflow_mail (signal_id, address, value_json, expires_at, sender_json)
          VALUES (${signalId}, ${address}, '"x"', ${expiresAt}, ${senderJson})
        `;
        const sender = (memberId: string) =>
          JSON.stringify({ requestedByMemberId: memberId, answeredAt: "2026-01-01T00:00:00.000Z" });
        yield* mail("mail-bound", '["key","w","mail"]', sender("m1"));
        yield* mail("mail-ambiguous", '["key","w","ambiguous"]', sender("m2"));
        yield* mail("mail-viewer", '["key","w","viewer"]', sender("m3"));
        yield* mail("mail-none-wait", '["key","w","none"]', sender("m1"));
        yield* mail("mail-mixed", '["key","w","mixed"]', sender("m4"));
        yield* mail(
          "mail-expired",
          '["key","w","expired"]',
          sender("m1"),
          "2026-01-01T00:00:00.000Z",
        );
        yield* mail("mail-run", '["run","r-p1","one"]', sender("m4"));
        const before = yield* sql<{ readonly waits: number; readonly mails: number }>`
          SELECT
            (SELECT COUNT(*) FROM workflow_waits) AS waits,
            (SELECT COUNT(*) FROM workflow_mail) AS mails
        `;
        yield* runMigrations();
        const rows = yield* sql<{
          readonly workflow: string;
          readonly channel: string;
          readonly project_id: string | null;
          readonly conflict_json: string | null;
        }>`SELECT workflow, channel, project_id, conflict_json FROM workflow_channels ORDER BY channel`;
        assert.deepStrictEqual(rows, [
          { workflow: "w", channel: "mixed", project_id: "p1", conflict_json: null },
          { workflow: "w", channel: "one", project_id: "p1", conflict_json: null },
          { workflow: "w", channel: "shared", project_id: null, conflict_json: '["p1","p2"]' },
        ]);
        const after = yield* sql<{ readonly waits: number; readonly mails: number }>`
          SELECT
            (SELECT COUNT(*) FROM workflow_waits) AS waits,
            (SELECT COUNT(*) FROM workflow_mail) AS mails
        `;
        assert.deepStrictEqual(after, before);
      }),
  );
});

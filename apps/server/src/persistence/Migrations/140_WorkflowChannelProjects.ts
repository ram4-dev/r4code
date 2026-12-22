import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

const jsonList = (values: ReadonlyArray<string>): string => JSON.stringify(values);

const projectOfSubject = (subjectJson: string | null): string | undefined => {
  if (subjectJson === null) return undefined;
  try {
    const subject = JSON.parse(subjectJson) as { readonly address?: unknown } | null;
    const address = subject?.address;
    if (typeof address !== "object" || address === null || Array.isArray(address)) {
      return undefined;
    }
    const projectId = (address as { readonly projectId?: unknown }).projectId;
    return typeof projectId === "string" && projectId.trim() !== "" ? projectId : undefined;
  } catch {
    return undefined;
  }
};

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const at = DateTime.formatIso(yield* DateTime.now);
  yield* sql`
    CREATE TABLE workflow_channels (
      workflow TEXT NOT NULL,
      channel TEXT NOT NULL,
      -- The one project this channel belongs to; null for a channel already spanning projects.
      project_id TEXT,
      -- JSON list of the projects an existing channel already spans; null for a normal binding.
      conflict_json TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (workflow, channel),
      CHECK ((project_id IS NULL) != (conflict_json IS NULL))
    )
  `;
  const waits = yield* sql<{
    readonly workflow: string;
    readonly channel: string;
    readonly subject_json: string | null;
  }>`
    SELECT w.workflow AS workflow, w.key AS channel, r.subject_json AS subject_json
    FROM workflow_waits w
    JOIN workflow_runs r ON r.run_id = w.run_id
    WHERE w.key IS NOT NULL
  `;
  const projectsByChannel = new Map<
    string,
    { readonly workflow: string; readonly channel: string; readonly projects: Set<string> }
  >();
  const addProject = (workflow: string, channel: string, projectId: string | undefined) => {
    if (projectId === undefined) return;
    const key = `${workflow}\u0000${channel}`;
    const entry = projectsByChannel.get(key) ?? { workflow, channel, projects: new Set<string>() };
    entry.projects.add(projectId);
    projectsByChannel.set(key, entry);
  };
  for (const wait of waits) {
    addProject(wait.workflow, wait.channel, projectOfSubject(wait.subject_json));
  }
  const channels = [...projectsByChannel.values()].toSorted((left, right) =>
    left.workflow === right.workflow
      ? left.channel.localeCompare(right.channel)
      : left.workflow.localeCompare(right.workflow),
  );
  for (const entry of channels) {
    const projects = [...entry.projects].toSorted();
    if (projects.length === 1) {
      yield* sql`
        INSERT INTO workflow_channels (workflow, channel, project_id, conflict_json, created_at)
        VALUES (${entry.workflow}, ${entry.channel}, ${projects[0]}, NULL, ${at})
        ON CONFLICT (workflow, channel) DO NOTHING
      `;
      continue;
    }
    yield* sql`
      INSERT INTO workflow_channels (workflow, channel, project_id, conflict_json, created_at)
      VALUES (${entry.workflow}, ${entry.channel}, NULL, ${jsonList(projects)}, ${at})
      ON CONFLICT (workflow, channel) DO NOTHING
    `;
    yield* Effect.logWarning(
      "Workflow channel already spans more than one project and stays blocked",
      { workflow: entry.workflow, channel: entry.channel, projects },
    );
  }
});

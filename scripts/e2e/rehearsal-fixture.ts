// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- Fixture timestamps are SQLite wall-clock fields.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

export interface RehearsalFixtureInput {
  readonly home: string;
  readonly workspace: string;
  readonly productionWorktree: string;
  readonly settleMarker: string;
}

export interface RehearsalFixtureState {
  readonly projectId: string;
  readonly scheduledTaskVersionState: string | null;
  readonly webhookPendingState: string | null;
  readonly pendingSettleCount: number;
  readonly botRunStatus: string | null;
  readonly checkpointStatus: string | null;
  readonly checkpointAttemptCount: number | null;
}

const databasePath = (home: string) => NodePath.join(home, "userdata", "statev2.sqlite");

const nowIso = () => new Date().toISOString();

export function seedRehearsalFixture(input: RehearsalFixtureInput): void {
  const db = new NodeSqlite.DatabaseSync(databasePath(input.home));
  try {
    const project = db
      .prepare("SELECT project_id FROM projection_projects WHERE workspace_root = ? LIMIT 1")
      .get(input.workspace) as { readonly project_id?: string } | undefined;
    const projectId = project?.project_id;
    if (!projectId) {
      throw new Error(`No project row for workspace ${input.workspace}`);
    }
    const at = nowIso();
    const scripts = [
      {
        id: "settle",
        name: "Settle marker",
        command: `printf 'settled\\n' > '${input.settleMarker}'`,
        icon: "play",
        runOnWorktreeCreate: false,
        runOnSettle: true,
      },
    ];
    db.prepare(
      "UPDATE projection_projects SET auto_pull = 1, scripts_json = ?, updated_at = ? WHERE project_id = ?",
    ).run(JSON.stringify(scripts), at, projectId);

    const settingsPath = NodePath.join(input.home, "userdata", "settings.json");
    NodeFS.mkdirSync(NodePath.dirname(settingsPath), { recursive: true });
    let settings: Record<string, unknown> = {};
    if (NodeFS.existsSync(settingsPath)) {
      try {
        settings = JSON.parse(NodeFS.readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
      } catch {
        settings = {};
      }
    }
    const providerInstances =
      typeof settings.providerInstances === "object" && settings.providerInstances !== null
        ? (settings.providerInstances as Record<string, unknown>)
        : {};
    providerInstances.claudeAgent = {
      ...(typeof providerInstances.claudeAgent === "object" &&
      providerInstances.claudeAgent !== null
        ? (providerInstances.claudeAgent as Record<string, unknown>)
        : {}),
      driver: "claudeAgent",
      enabled: false,
    };
    const overrides =
      typeof settings.projectSettingsOverrides === "object" &&
      settings.projectSettingsOverrides !== null
        ? (settings.projectSettingsOverrides as Record<string, unknown>)
        : {};
    const projectOverride =
      typeof overrides[projectId] === "object" && overrides[projectId] !== null
        ? (overrides[projectId] as Record<string, unknown>)
        : {};
    overrides[projectId] = {
      ...projectOverride,
      defaultAutoPull: true,
      providerInstances: {
        ...(typeof projectOverride.providerInstances === "object" &&
        projectOverride.providerInstances !== null
          ? (projectOverride.providerInstances as Record<string, unknown>)
          : {}),
        claudeAgent: { enabled: true },
      },
    };
    settings.providerInstances = providerInstances;
    settings.projectSettingsOverrides = overrides;
    settings.defaultAutoPull = true;
    settings.workflowsEnabled = true;
    settings.sidebarAutoSettleOnMerge = true;
    NodeFS.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));

    const settleThreadId = "thread:rehearsal-settle";
    const threadPayload = {
      thread: {
        createdBy: "user",
        creationSource: "server",
        id: settleThreadId,
        projectId,
        title: "Rehearsal settle thread",
        providerInstanceId: "claudeAgent",
        modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: input.productionWorktree,
        activeProviderThreadId: null,
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: settleThreadId,
        },
        forkedFrom: null,
        createdAt: at,
        updatedAt: at,
        archivedAt: null,
        settledOverride: "settled",
        settledAt: at,
        unsettledAt: null,
        snoozedUntil: null,
        snoozedAt: null,
        lastSnoozeWakeAt: null,
        pinnedAt: null,
        autoSettleDisabledAt: null,
        lastVisitedAt: null,
      },
      runs: [],
      attempts: [],
      nodes: [],
      subagents: [],
      providerSessions: [],
      providerThreads: [],
      providerTurns: [],
      runtimeRequests: [],
      messages: [],
      plans: [],
      turnItems: [],
      checkpointScopes: [],
      checkpoints: [],
      contextHandoffs: [],
      contextTransfers: [],
      visibleTurnItems: [],
      updatedAt: at,
    };
    db.prepare(
      `INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        active_provider_thread_id, created_at, updated_at, archived_at, deleted_at,
        payload_json, provider_instance_id
      ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL, ?, ?)`,
    ).run(
      settleThreadId,
      projectId,
      "Rehearsal settle thread",
      "claudeAgent",
      "full-access",
      "default",
      at,
      at,
      JSON.stringify(threadPayload),
      "claudeAgent",
    );
    db.prepare("INSERT INTO pending_settle_scripts (thread_id, settled_at) VALUES (?, ?)").run(
      settleThreadId,
      at,
    );

    const checkpointPayload = JSON.stringify({
      type: "checkpoint.capture",
      runId: "run:rehearsal-checkpoint",
      scopeId: "scope:rehearsal-checkpoint",
    });
    db.prepare(
      `INSERT INTO orchestration_v2_effect_outbox (
        effect_id, command_id, thread_id, effect_type, payload_json, status,
        attempt_count, available_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)`,
    ).run(
      "effect:rehearsal-checkpoint",
      "command:rehearsal-checkpoint",
      settleThreadId,
      "checkpoint.capture",
      checkpointPayload,
      at,
      at,
      at,
    );

    const botId = "bot:rehearsal";
    const botSettings = {
      instructions: "Rehearsal bot",
      modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      toolOverrides: {},
      credentialRefs: [],
      maxConcurrentRuns: 1,
    };
    db.prepare(
      `INSERT INTO project_bots (
        bot_id, project_id, name, settings_json, notes, notes_version, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, '', 0, 'active', ?, ?)`,
    ).run(botId, projectId, "Rehearsal Bot", JSON.stringify(botSettings), at, at);
    db.prepare(
      `INSERT INTO project_bot_runs (
        run_id, bot_id, project_id, thread_id, post_id, invoked_by, invoked_by_name,
        requested_by_member_id, hop, prompt, notes_version, created_by, status, detail,
        queued_at, started_at, ended_at
      ) VALUES (?, ?, ?, NULL, NULL, ?, ?, NULL, 0, ?, 0, 'user', 'queued', NULL, ?, NULL, NULL)`,
    ).run("run:rehearsal-bot", botId, projectId, "owner", "Owner", "Run a rehearsal turn", at);

    const taskId = "task:rehearsal";
    const taskJson = {
      id: taskId,
      title: "Rehearsal recipe",
      prompt: "Review the pull request",
      enabled: true,
      schedule: { type: "interval", everyMs: 3_600_000 },
      projectId,
      threadId: null,
      threadMode: "new_thread",
      workspaceStrategy: { type: "root" },
      modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "user",
      creationSource: "server",
      createdAt: at,
      updatedAt: at,
      nextRunAt: null,
      lastRunAt: null,
      lastRunStatus: "never",
      lastRunError: null,
      runCount: 0,
      github: {
        repository: "ram4-dev/r4code",
        events: ["opened", "synchronize"],
        permissions: { readPullRequest: true, publishReview: true, createIssue: true },
      },
    };
    db.prepare(
      `INSERT INTO scheduled_tasks (
        task_id, title, prompt, enabled, schedule_json, project_id, thread_id,
        workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
        created_by, creation_source, created_at, updated_at, next_run_at, last_run_at,
        last_run_status, last_run_error, run_count, github_json, thread_mode
      ) VALUES (?, ?, ?, 1, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'never', NULL, 0, ?, 'new_thread')`,
    ).run(
      taskId,
      "Rehearsal recipe",
      "Review the pull request",
      JSON.stringify(taskJson.schedule),
      projectId,
      JSON.stringify(taskJson.workspaceStrategy),
      JSON.stringify(taskJson.modelSelection),
      taskJson.runtimeMode,
      taskJson.interactionMode,
      taskJson.createdBy,
      taskJson.creationSource,
      at,
      at,
      JSON.stringify(taskJson.github),
    );
    db.prepare(
      `INSERT INTO scheduled_task_github_versions (
        task_id, version_key, delivery_id, installation, github_delivery, repository,
        number, head_sha, fork, state, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'queued', ?, ?)`,
    ).run(
      taskId,
      "version:rehearsal",
      "delivery:rehearsal",
      "repository:1",
      "github-delivery:rehearsal",
      "ram4-dev/r4code",
      99,
      "0123456789abcdef0123456789abcdef01234567",
      at,
      at,
    );
    db.prepare(
      `INSERT INTO scheduled_task_webhook_pending (
        delivery_id, task_id, coalesce_key, due_at, state, task_json, request_json, delivery_ids_json
      ) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
    ).run(
      "delivery:rehearsal",
      taskId,
      "rehearsal-coalesce",
      Date.now() - 1_000,
      JSON.stringify(taskJson),
      JSON.stringify({
        method: "POST",
        path: `/api/hooks/${taskId}/token`,
        query: "",
        headers: {},
        bodyText: "{}",
      }),
      JSON.stringify(["delivery:rehearsal"]),
    );
  } finally {
    db.close();
  }
}

export function readRehearsalFixture(home: string): RehearsalFixtureState {
  const db = new NodeSqlite.DatabaseSync(databasePath(home), { readOnly: true });
  try {
    const project = db
      .prepare("SELECT project_id FROM projection_projects ORDER BY created_at LIMIT 1")
      .get() as { readonly project_id?: string } | undefined;
    const version = db
      .prepare(
        "SELECT state FROM scheduled_task_github_versions WHERE delivery_id = 'delivery:rehearsal'",
      )
      .get() as { readonly state?: string } | undefined;
    const pending = db
      .prepare(
        "SELECT state FROM scheduled_task_webhook_pending WHERE delivery_id = 'delivery:rehearsal'",
      )
      .get() as { readonly state?: string } | undefined;
    const settle = db.prepare("SELECT COUNT(*) AS count FROM pending_settle_scripts").get() as
      | { readonly count?: number }
      | undefined;
    const botRun = db
      .prepare("SELECT status FROM project_bot_runs WHERE run_id = 'run:rehearsal-bot'")
      .get() as { readonly status?: string } | undefined;
    const checkpoint = db
      .prepare(
        "SELECT status, attempt_count FROM orchestration_v2_effect_outbox WHERE effect_id = 'effect:rehearsal-checkpoint'",
      )
      .get() as { readonly status?: string; readonly attempt_count?: number } | undefined;
    return {
      projectId: project?.project_id ?? "",
      scheduledTaskVersionState: version?.state ?? null,
      webhookPendingState: pending?.state ?? null,
      pendingSettleCount: Number(settle?.count ?? 0),
      botRunStatus: botRun?.status ?? null,
      checkpointStatus: checkpoint?.status ?? null,
      checkpointAttemptCount:
        checkpoint?.attempt_count === undefined ? null : Number(checkpoint.attempt_count),
    };
  } finally {
    db.close();
  }
}

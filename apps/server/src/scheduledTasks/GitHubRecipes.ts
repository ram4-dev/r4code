import {
  MessageId,
  type OrchestrationV2Run,
  type ProjectId,
  type ScheduledTask,
  type ScheduledTaskError,
  ThreadId,
} from "@t3tools/contracts";
import {
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  subagentResultForRun,
} from "@t3tools/provider-core/server/subagentProjection";
import type { ReviewRecipeApi } from "@t3tools/source-control-core/server/driver";
import { latestRootProviderFailure } from "@t3tools/shared/orchestrationV2ThreadError";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as RehearsalPolicy from "../rehearsal/RehearsalPolicy.ts";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SourceControlBuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import {
  effectMarker,
  failureIssue,
  GITHUB_HOST,
  type GitHubPullRequestVersion,
  recipeContext,
  reviewBody,
  versionKey,
} from "./githubRecipe.ts";

/** The host API recipes publish through; null when this build has no GitHub driver. */
export class ReviewRecipeHost extends Context.Service<
  ReviewRecipeHost,
  { readonly api: ReviewRecipeApi | null }
>()("t3/scheduledTasks/GitHubRecipes/ReviewRecipeHost") {}

export const layer = Layer.effect(
  ReviewRecipeHost,
  Effect.gen(function* () {
    const drivers = yield* SourceControlBuiltInDrivers.SourceControlDrivers;
    return {
      api: drivers.find(({ driver }) => driver.kind === "github")?.instance.reviewRecipes ?? null,
    };
  }),
);

/** The message a webhook delivery's run starts from; runTask derives the same id. */
const webhookRunMessageId = (taskId: string, deliveryId: string) =>
  MessageId.make(`scheduled-task-message:${taskId}:webhook:${deliveryId}`);

const RUN_WAIT_MS = 24 * 60 * 60 * 1_000;
const RETRY_EVERY = Duration.minutes(5);
const NO_CONNECTION = "This server has no GitHub connection.";
const UNSUCCESSFUL: Record<string, string> = {
  failed: "The run failed.",
  interrupted: "The run was stopped.",
  cancelled: "The run was cancelled.",
  rolled_back: "The run was rolled back.",
};

interface VersionRow {
  readonly task_id: string;
  readonly version_key: string;
  readonly delivery_id: string;
  readonly repository: string;
  readonly number: number;
  readonly head_sha: string;
  readonly fork: number;
  readonly state: string;
  readonly thread_id: string | null;
  readonly effect_kind: string | null;
  readonly effect_title: string | null;
  readonly effect_body: string | null;
  readonly effect_since: string | null;
  readonly error: string | null;
}

type RunResult =
  | { readonly _tag: "replied"; readonly reply: string }
  | { readonly _tag: "withheld"; readonly reason: string }
  | { readonly _tag: "failed"; readonly error: string };

const iso = (value: DateTime.DateTime) => DateTime.formatIso(DateTime.toUtc(value));

/**
 * The ledger behind GitHub recipes. Each pull request version gets one row, claimed with the
 * delivery before GitHub hears back; the row carries the run, then the one effect it owes.
 */
export const make = Effect.fn("GitHubRecipes.make")(function* (deps: {
  readonly findTask: (
    id: ScheduledTask["id"],
  ) => Effect.Effect<ScheduledTask | null, ScheduledTaskError>;
  /** Shows a publication problem where the task's last run status is shown. */
  readonly reportFailure: (taskId: string, error: string) => Effect.Effect<void>;
  /** Clears a problem \`reportFailure\` showed once a later attempt got through. */
  readonly reportRecovered: (taskId: string, error: string) => Effect.Effect<void>;
}) {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const host = yield* Effect.serviceOption(ReviewRecipeHost);
  const api = Option.isSome(host) ? host.value.api : null;
  const scope = yield* Effect.scope;
  // One write to GitHub at a time keeps a retry from racing the attempt it repeats.
  const publishing = yield* Semaphore.make(1);
  const now = DateTime.now.pipe(Effect.map(iso));
  // GitHub filters by its own clock, so look back past any skew between the two.
  const lookBackFrom = DateTime.now.pipe(
    Effect.map((at) => iso(DateTime.subtract(at, { hours: 1 }))),
  );

  const rowFor = (deliveryId: string) =>
    sql<VersionRow>`
      SELECT task_id, version_key, delivery_id, repository, number, head_sha, fork, state, thread_id,
        effect_kind, effect_title, effect_body, effect_since, error
      FROM scheduled_task_github_versions WHERE delivery_id = ${deliveryId}
    `.pipe(Effect.map((rows) => rows[0] ?? null));

  const taskOf = (row: VersionRow) =>
    deps.findTask(row.task_id as ScheduledTask["id"]).pipe(Effect.orElseSucceed(() => null));

  /** Moves a row to done only from `from`, so a second settle of the same run changes nothing. */
  const finish = Effect.fn("GitHubRecipes.finish")(function* (
    deliveryId: string,
    from: ReadonlyArray<string>,
    outcome: string,
    fields: { readonly url?: string; readonly error?: string },
  ) {
    const [first = "", second = first] = from;
    const done = yield* sql<{ delivery_id: string }>`
      UPDATE scheduled_task_github_versions
      SET state = 'done', outcome = ${outcome}, remote_url = ${fields.url ?? null},
        error = ${fields.error ?? null}, updated_at = ${yield* now}
      WHERE delivery_id = ${deliveryId} AND state IN (${first}, ${second})
      RETURNING delivery_id
    `;
    return done.length > 0;
  });

  /** Claims a version inside the caller's transaction; false when it was already claimed. */
  const claim = Effect.fn("GitHubRecipes.claim")(function* (
    taskId: string,
    deliveryId: string,
    version: GitHubPullRequestVersion,
  ) {
    const at = yield* now;
    // The `fork` column holds whether the head is untrusted, which a bot's head is too.
    const rows = yield* sql<{ task_id: string }>`
      INSERT INTO scheduled_task_github_versions (task_id, version_key, delivery_id, installation,
        github_delivery, repository, number, head_sha, fork, state, created_at, updated_at)
      VALUES (${taskId}, ${versionKey(version)}, ${deliveryId}, ${version.installation},
        ${version.githubDelivery}, ${version.repository}, ${version.number}, ${version.headSha},
        ${version.untrusted ? 1 : 0}, 'queued', ${at}, ${at})
      ON CONFLICT (task_id, version_key) DO NOTHING
      RETURNING task_id
    `;
    return rows.length > 0;
  });

  const release = (deliveryId: string) =>
    sql`DELETE FROM scheduled_task_github_versions WHERE delivery_id = ${deliveryId} AND state = 'queued'`;

  /** The context a run starts with, read by the server so the agent needs no GitHub credential. */
  const prepare = Effect.fn("GitHubRecipes.prepare")(function* (
    task: ScheduledTask,
    deliveryId: string,
    budget: number,
  ) {
    const recipe = task.github;
    if (recipe === undefined) return null;
    const row = yield* rowFor(deliveryId);
    if (row === null) return null;
    const version = {
      repository: row.repository,
      number: row.number,
      headSha: row.head_sha,
      untrusted: row.fork === 1,
    };
    // A restart found the run already launched: its context is in the thread, so nothing is read.
    if (row.state === "running") {
      return { context: null, untrusted: version.untrusted, readError: null, skip: null };
    }
    // Settled before the delivery's own record, so there is nothing left to run.
    if (row.state !== "queued") {
      const skip = "This pull request version was already handled.";
      return { context: null, untrusted: version.untrusted, readError: null, skip };
    }
    const read = !recipe.permissions.readPullRequest
      ? { pullRequest: null, readError: null, retryable: false }
      : api === null
        ? { pullRequest: null, readError: NO_CONNECTION, retryable: false }
        : yield* api
            .readPullRequest({ host: GITHUB_HOST, repository: row.repository, number: row.number })
            .pipe(
              Effect.map((pullRequest) => ({ pullRequest, readError: null, retryable: false })),
              Effect.catch((error) =>
                Effect.succeed({
                  pullRequest: null,
                  readError: error.message,
                  retryable: error.retryable,
                }),
              ),
            );
    // A passing failure leaves the version unclaimed, so GitHub's redelivery can try it again.
    if (read.readError !== null && read.retryable) {
      const skip = `${read.readError} Redeliver the event from GitHub to try again.`;
      yield* deps.reportFailure(task.id, skip);
      return { context: null, untrusted: version.untrusted, readError: null, skip };
    }
    // A review without the pull request in front of it is no review, so the version fails instead.
    if (read.readError !== null)
      return { context: null, untrusted: version.untrusted, readError: read.readError, skip: null };
    // GitHub serves the head as it is now, so a version a later push replaced is not reviewed.
    if (read.pullRequest !== null && read.pullRequest.headSha !== row.head_sha) {
      const skip = `The pull request moved on to ${read.pullRequest.headSha.slice(0, 7)} before this commit was reviewed.`;
      yield* finish(deliveryId, ["queued"], "superseded", { error: skip });
      return { context: null, untrusted: version.untrusted, readError: null, skip };
    }
    return {
      context: recipeContext({ recipe, version, pullRequest: read.pullRequest, budget }),
      untrusted: version.untrusted,
      readError: null,
      skip: null,
    };
  });

  /** Moves the row to an effect only from `from`, so a second settle changes nothing. */
  const startEffect = Effect.fn("GitHubRecipes.startEffect")(function* (
    row: VersionRow,
    from: ReadonlyArray<string>,
    effect: {
      readonly kind: "review" | "issue";
      readonly title: string | null;
      readonly body: string;
    },
    error: string | null,
  ) {
    const [first = "", second = first] = from;
    const moved = yield* sql<{ delivery_id: string }>`
      UPDATE scheduled_task_github_versions
      SET state = 'publishing', effect_kind = ${effect.kind}, effect_title = ${effect.title},
        effect_body = ${effect.body}, effect_since = ${yield* lookBackFrom}, error = ${error},
        updated_at = ${yield* now}
      WHERE delivery_id = ${row.delivery_id} AND state IN (${first}, ${second})
      RETURNING delivery_id
    `;
    return moved.length > 0;
  });

  const startIssue = Effect.fn("GitHubRecipes.startIssue")(function* (
    row: VersionRow,
    from: ReadonlyArray<string>,
    error: string,
  ) {
    // The issue says only what is safe to publish; the raw error stays in this log and the task.
    yield* Effect.logWarning("A GitHub recipe review failed", {
      taskId: row.task_id,
      version: row.version_key,
      error,
    });
    const issue = failureIssue({
      version: { repository: row.repository, number: row.number, headSha: row.head_sha },
      error,
      marker: effectMarker("issue", row.task_id, row.version_key),
    });
    return yield* startEffect(
      row,
      from,
      { kind: "issue", title: issue.title, body: issue.body },
      error,
    );
  });

  /** One attempt at the row's effect; true when the row moved on to another effect to publish. */
  const publishOnce = Effect.fn("GitHubRecipes.publishOnce")(function* (deliveryId: string) {
    if (yield* RehearsalPolicy.isRehearsalActive) return false;
    const row = yield* rowFor(deliveryId);
    if (row === null || row.state !== "publishing" || row.effect_body === null) return false;
    const body = row.effect_body;
    const recipe = (yield* taskOf(row))?.github;
    const kind = row.effect_kind === "issue" ? "issue" : "review";
    const from = ["publishing"];
    if (
      recipe === undefined ||
      recipe.repository.toLowerCase() !== row.repository.toLowerCase() ||
      (kind === "review" ? !recipe.permissions.publishReview : !recipe.permissions.createIssue)
    ) {
      yield* finish(deliveryId, from, "skipped", {
        error: "The recipe no longer allows this, so it was not published.",
      });
      return false;
    }
    if (api === null) {
      yield* sql`UPDATE scheduled_task_github_versions SET error = ${NO_CONNECTION} WHERE delivery_id = ${deliveryId}`;
      yield* deps.reportFailure(row.task_id, NO_CONNECTION);
      return false;
    }
    const target = { host: GITHUB_HOST, repository: row.repository };
    const marker = effectMarker(kind, row.task_id, row.version_key);
    // An earlier attempt's answer may have been lost after GitHub kept it, so look for it first.
    const attempt =
      kind === "review"
        ? api.findReview({ ...target, number: row.number, marker }).pipe(
            Effect.filterOrElse(
              (found): found is { readonly url: string } => found !== null,
              () =>
                api.createReview({ ...target, number: row.number, commitId: row.head_sha, body }),
            ),
          )
        : api
            .findIssue({ ...target, marker, since: row.effect_since ?? "1970-01-01T00:00:00Z" })
            .pipe(
              Effect.filterOrElse(
                (found): found is { readonly url: string } => found !== null,
                () =>
                  api.createIssue({
                    ...target,
                    title: row.effect_title ?? "R4Code review failed",
                    body,
                  }),
              ),
            );
    const result = yield* Effect.result(attempt);
    if (result._tag === "Success") {
      yield* finish(deliveryId, from, "published", { url: result.success.url });
      // A published issue reports a failure, so the task keeps showing it; a review recovered.
      if (row.error !== null) {
        yield* kind === "issue"
          ? deps.reportFailure(row.task_id, row.error)
          : deps.reportRecovered(row.task_id, row.error);
      }
      return false;
    }
    const error = result.failure;
    if (error.retryable) {
      // An issue's row keeps the failure it reports; the retry's problem shows on the task alone.
      if (kind === "review") {
        yield* sql`UPDATE scheduled_task_github_versions SET error = ${error.message}, updated_at = ${yield* now} WHERE delivery_id = ${deliveryId}`;
      }
      yield* deps.reportFailure(row.task_id, error.message);
      return false;
    }
    yield* deps.reportFailure(row.task_id, error.message);
    if (kind === "review" && recipe.permissions.createIssue) {
      return yield* startIssue(row, from, error.message);
    }
    yield* finish(deliveryId, from, "failed", { error: error.message });
    return false;
  });

  const publish = (deliveryId: string) =>
    publishing
      .withPermit(
        publishOnce(deliveryId).pipe(Effect.repeat({ while: (movedOn) => movedOn, times: 1 })),
      )
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not publish a GitHub recipe effect", { cause }),
        ),
        Effect.asVoid,
      );

  /** Turns a finished run into the one effect its version owes. */
  const settle = Effect.fn("GitHubRecipes.settle")(function* (
    deliveryId: string,
    result: RunResult,
  ) {
    if (yield* RehearsalPolicy.isRehearsalActive) return;
    const row = yield* rowFor(deliveryId);
    if (row === null || (row.state !== "queued" && row.state !== "running")) return;
    const recipe = (yield* taskOf(row))?.github;
    const from = ["queued", "running"];
    if (recipe === undefined) {
      yield* finish(deliveryId, from, "skipped", {});
      return;
    }
    const outcome: RunResult =
      result._tag === "replied" && result.reply.trim() === ""
        ? { _tag: "failed", error: "The run finished without a reply." }
        : result;
    if (outcome._tag === "withheld") {
      if (yield* finish(deliveryId, from, "withheld", { error: outcome.reason })) {
        yield* deps.reportFailure(row.task_id, outcome.reason);
      }
      return;
    }
    if (outcome._tag === "replied") {
      // An untrusted author can steer the run, so its reply is never published without the owner.
      if (!recipe.permissions.publishReview || row.fork === 1) {
        yield* finish(deliveryId, from, "kept", {});
        return;
      }
      const body = reviewBody(outcome.reply, effectMarker("review", row.task_id, row.version_key));
      if (yield* startEffect(row, from, { kind: "review", title: null, body }, null)) {
        yield* publish(deliveryId);
      }
      return;
    }
    const moved = recipe.permissions.createIssue
      ? yield* startIssue(row, from, outcome.error)
      : yield* finish(deliveryId, from, "failed", { error: outcome.error });
    if (!moved) return;
    yield* deps.reportFailure(row.task_id, outcome.error);
    if (recipe.permissions.createIssue) yield* publish(deliveryId);
  });

  /** A project member's words in the run would reach GitHub under the owner's credential. */
  const memberJoined = Effect.fn("GitHubRecipes.memberJoined")(function* (
    thread: { readonly projectId: ProjectId; readonly threadId: ThreadId },
    runs: ReadonlyArray<OrchestrationV2Run>,
  ) {
    if (runs.some((run) => run.requestedByMemberId !== undefined)) return true;
    // A recipe run has its own thread, so any member's answer to one of its requests counts.
    const { messages, runtimeRequests } = yield* threads.getProjectThreadRecords(
      thread,
      ["messages", "runtimeRequests"],
      { messageRunIds: runs.map((run) => run.id) },
    );
    // Another agent's words may carry a member's, since MCP sends do not say whose they are.
    return (
      messages.some(
        (message) =>
          message.requestedByMemberId !== undefined ||
          message.senderThreadId !== undefined ||
          message.linkedSender !== undefined,
      ) || runtimeRequests.some((request) => request.requestedByMemberId !== undefined)
    );
  });

  const outcomeOf = Effect.fn("GitHubRecipes.outcomeOf")(function* (
    threadId: ThreadId,
    messageId: MessageId,
  ) {
    const failed = (error: string): RunResult => ({ _tag: "failed", error });
    const shell = yield* threads.getThreadShell(threadId);
    if (shell === null) return failed("The run's thread was deleted.");
    const thread = { projectId: shell.projectId, threadId };
    const {
      runs: [dispatched],
    } = yield* threads.getProjectThreadRecords(thread, ["runs"], {
      scheduledRunMessageId: messageId,
    });
    if (dispatched === undefined) return failed("The run never started.");
    const { run } = yield* threads.waitForThread({
      ...thread,
      runId: dispatched.id,
      timeoutMs: RUN_WAIT_MS,
    });
    if (run === null) return failed("The run disappeared.");
    if (!ThreadManagementService.isTerminalRunStatus(run.status)) return null;
    if (yield* memberJoined(thread, run.id === dispatched.id ? [run] : [dispatched, run])) {
      return {
        _tag: "withheld",
        reason: "A project member took part in this run, so its result was not published.",
      } satisfies RunResult;
    }
    if (run.status !== "completed") {
      const { turnItems } = yield* threads.getProjectThreadRecords(thread, ["turnItems"], {
        turnItemRunId: run.id,
        turnItemTypes: ["error"],
        turnItemStatuses: ["failed"],
      });
      return failed(
        latestRootProviderFailure(run, turnItems)?.message ??
          UNSUCCESSFUL[run.status] ??
          "The run did not finish.",
      );
    }
    const records = yield* threads.getThreadRecords(
      threadId,
      ["messages", "turnItems", "providerTurns"],
      {
        messageRoles: ["assistant"],
        messageRunIds: [run.id],
        turnItemRunId: run.id,
        turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
        providerTurnAttemptIds: run.activeAttemptId === null ? [] : [run.activeAttemptId],
      },
    );
    return { _tag: "replied", reply: subagentResultForRun(records, run).text } satisfies RunResult;
  });

  const follow = (deliveryId: string, threadId: ThreadId, taskId: string) =>
    outcomeOf(threadId, webhookRunMessageId(taskId, deliveryId)).pipe(
      // A run waiting on approvals can outlast one wait.
      Effect.repeat({ while: (result) => result === null }),
      Effect.retry(Schedule.spaced(RETRY_EVERY)),
      Effect.flatMap((result) => (result === null ? Effect.void : settle(deliveryId, result))),
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not follow a GitHub recipe run", { cause }),
      ),
      Effect.forkIn(scope),
      Effect.asVoid,
    );

  /** Right after the launch, so a restart never finds the run going and its version queued. */
  const markDispatched = Effect.fn("GitHubRecipes.markDispatched")(function* (
    deliveryId: string,
    threadId: ThreadId,
  ) {
    yield* sql`
      UPDATE scheduled_task_github_versions SET state = 'running', thread_id = ${threadId},
        updated_at = ${yield* now}
      WHERE delivery_id = ${deliveryId} AND state = 'queued'
    `;
  });

  /** The run is in its thread: follow it to the effect it owes. */
  const dispatched = (taskId: string, deliveryId: string, threadId: ThreadId) =>
    follow(deliveryId, threadId, taskId);

  const dispatchFailed = (deliveryId: string, error: string) =>
    settle(deliveryId, { _tag: "failed", error });

  /** After a restart: follow runs still going and finish effects whose answer was never recorded. */
  const resume = Effect.gen(function* () {
    const rows = yield* sql<{
      task_id: string;
      delivery_id: string;
      state: string;
      thread_id: string | null;
    }>`
      SELECT task_id, delivery_id, state, thread_id FROM scheduled_task_github_versions
      WHERE state IN ('running', 'publishing')
    `;
    for (const row of rows) {
      if (row.state === "publishing") yield* publish(row.delivery_id);
      else if (row.thread_id !== null) {
        yield* follow(row.delivery_id, ThreadId.make(row.thread_id), row.task_id);
      }
    }
  });

  const retryPublishing = sql<{ delivery_id: string }>`
    SELECT delivery_id FROM scheduled_task_github_versions WHERE state = 'publishing'
  `.pipe(
    Effect.flatMap((rows) =>
      Effect.forEach(rows, (row) => publish(row.delivery_id), { discard: true }),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not retry GitHub recipe effects", { cause }),
    ),
  );

  const start = Effect.gen(function* () {
    if (yield* RehearsalPolicy.isRehearsalActive) return;
    yield* resume;
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("Could not resume GitHub recipes", { cause })),
    Effect.andThen(
      retryPublishing.pipe(Effect.delay(RETRY_EVERY), Effect.repeat(Schedule.spaced(RETRY_EVERY))),
    ),
    Effect.forkIn(scope),
    Effect.asVoid,
  );

  return {
    claim,
    release,
    prepare,
    markDispatched,
    dispatched,
    dispatchFailed,
    settle,
    publish,
    start,
  };
});

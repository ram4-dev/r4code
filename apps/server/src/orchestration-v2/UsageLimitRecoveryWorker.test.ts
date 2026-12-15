import { assert, describe, it } from "@effect/vitest";
import { MessageId, RunId, ThreadId, type OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectBotRegistry from "../bots/ProjectBotRegistry.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import { limitRecoveryCommand } from "./UsageLimitRecoveryWorker.ts";

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    const queries = yield* Queue.unbounded<number>();
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Clock.currentTimeMillis.pipe(
                Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
                Effect.as([]),
              ),
            // One armed thread resets at 60s.
            getLimitRecoveryWakeAt: (now) =>
              Effect.succeed(
                DateTime.toEpochMillis(now) < startMs + 60_000 ? startMs + 60_000 : null,
              ),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({}),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.fromQueue(events),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);
      yield* Queue.offer(events, {
        type: "turn-item.updated",
        payload: { type: "assistant_message" },
      } as never);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
      yield* TestClock.adjust("5 seconds");
      // A streaming item at 90s does not wake it; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(layer));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });
});

it.effect("a deleted bot's thread leaves the usage-limit sweep nothing to resume", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const facts = yield* Queue.unbounded<"dispatch" | "wake">();
    const failed = failedThread(10 * 60_000, 60_000);
    const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
      ...failed,
      limitRecovery: {
        runId: failed.latestRunId!,
        resetAt: failed.usageLimitResetAt!,
        autoResume: true,
        snooze: false,
      },
    };
    assert.equal(limitRecoveryCommand(candidate, true, nowMs)?.type, "message.dispatch");
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () => Effect.succeed([candidate]),
            getLimitRecoveryWakeAt: () => Queue.offer(facts, "wake").pipe(Effect.as(null)),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            dispatch: () =>
              Queue.offer(facts, "dispatch").pipe(Effect.as({ sequence: 0, storedEvents: [] })),
          }),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.never,
            autoArmLimitRecovery: () => Effect.void,
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
            } as never),
            streamChanges: Stream.never,
          }),
          Layer.mock(ProjectBotRegistry.ProjectBotRegistry)({
            // The bot row is gone, but its thread is still recorded as a bot thread.
            botForThread: () => Effect.succeedNone,
            isBotThread: (id) => Effect.succeed(id === candidate.id),
            openRunTurn: () => Effect.succeedSome(MessageId.make("bot-run:open")),
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      assert.equal(yield* Queue.take(facts), "wake");
      assert.equal(yield* Queue.size(facts), 0);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("a refused bot continuation leaves the usage-limit sweep nothing to resume", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const facts = yield* Queue.unbounded<"dispatch" | "wake">();
    const failed = failedThread(10 * 60_000, 60_000);
    const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
      ...failed,
      limitRecovery: {
        runId: failed.latestRunId!,
        resetAt: failed.usageLimitResetAt!,
        autoResume: true,
        snooze: false,
      },
    };
    // On its own the candidate is actionable; only the bot's closed window keeps the sweep off it.
    assert.equal(limitRecoveryCommand(candidate, true, nowMs)?.type, "message.dispatch");
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () => Effect.succeed([candidate]),
            getLimitRecoveryWakeAt: () => Queue.offer(facts, "wake").pipe(Effect.as(null)),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            dispatch: () =>
              Queue.offer(facts, "dispatch").pipe(Effect.as({ sequence: 0, storedEvents: [] })),
          }),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.never,
            autoArmLimitRecovery: () => Effect.void,
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
            } as never),
            streamChanges: Stream.never,
          }),
          Layer.mock(ProjectBotRegistry.ProjectBotRegistry)({
            botForThread: (id) =>
              Effect.succeed(
                id === candidate.id ? Option.some({ status: "active" } as never) : Option.none(),
              ),
            isBotThread: (id) => Effect.succeed(id === candidate.id),
            openRunTurn: () => Effect.succeedNone,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      // The sweep skipped the bot's thread and asked when to wake, so it counted nothing as acted.
      assert.equal(yield* Queue.take(facts), "wake");
      assert.equal(yield* Queue.size(facts), 0);
    }).pipe(Effect.provide(layer));
  }),
);

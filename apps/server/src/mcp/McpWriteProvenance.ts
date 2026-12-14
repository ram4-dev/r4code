import { UNATTRIBUTABLE_MEMBER_ID } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";

/**
 * The member an MCP write acts for: `None` is the owner, `Some(memberId)` is that member, and
 * `Some(UNATTRIBUTABLE_MEMBER_ID)` is a thread call whose run could not be read. A write that
 * never passed the dispatch edge defaults to unattributable, never to the owner.
 */
export const McpWriteProvenance = Context.Reference<Option.Option<string>>(
  "t3/mcp/McpWriteProvenance",
  { defaultValue: () => Option.some(UNATTRIBUTABLE_MEMBER_ID) },
);

export const writeProvenanceOf = Effect.fn("McpWriteProvenance.forCaller")(function* (
  scope: McpInvocationContext.McpInvocationScope,
) {
  // A threadless owner-approved client or the owner's own session acts as the owner; a
  // threadless scope with no client has no actor.
  if (scope.thread === undefined) {
    return scope.client === undefined
      ? Option.some(UNATTRIBUTABLE_MEMBER_ID)
      : Option.none<string>();
  }
  const threads = yield* Effect.serviceOption(ThreadManagementService.ThreadManagementService);
  if (Option.isNone(threads)) return Option.some(UNATTRIBUTABLE_MEMBER_ID);
  const threadId = scope.thread.threadId;
  const shell = yield* threads.value
    .getThreadShell(threadId)
    .pipe(Effect.catchCause(() => Effect.succeed(null)));
  if (shell === null || shell.activeRunId === null) return Option.some(UNATTRIBUTABLE_MEMBER_ID);
  const run = yield* Effect.gen(function* () {
    const projection = yield* threads.value.getProjectThreadRecords(
      { projectId: shell.projectId, threadId },
      ["runs"],
    );
    if (projection === null) return undefined;
    if (!Array.isArray(projection.runs)) return undefined;
    return projection.runs.find((candidate) => candidate.id === shell.activeRunId);
  }).pipe(Effect.catchCause(() => Effect.succeed(undefined)));
  if (run === undefined) return Option.some(UNATTRIBUTABLE_MEMBER_ID);
  return Option.fromNullishOr(run.requestedByMemberId);
});

export const requestedByMemberIdOf = (provenance: Option.Option<string>): string | undefined =>
  Option.getOrUndefined(provenance);

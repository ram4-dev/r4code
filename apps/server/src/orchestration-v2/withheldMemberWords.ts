import {
  isDeliveredProviderTurn,
  type MessageId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import * as ProjectMemberGrants from "../auth/ProjectMemberGrants.ts";
import type { ProjectionStoreV2Shape } from "./ProjectionStore.ts";

type Grants = Option.Option<ProjectMemberGrants.ProjectMemberGrants["Service"]>;
export type WithheldWordsSource = Pick<
  OrchestrationV2ThreadProjection,
  "thread" | "runs" | "providerTurns"
> &
  Partial<Pick<OrchestrationV2ThreadProjection, "messages">>;

const SETTLED = new Set(["completed", "interrupted", "failed", "cancelled", "rolled_back"]);

/**
 * Messages a member sent that never reached a provider, once that member can no longer run the
 * project. No provider input may carry them: not a resume, a retry's missed history, a handoff or
 * a side chat's digest. Words a provider already accepted stay in history.
 */
export const withheldMemberMessages = Effect.fn("withheldMemberMessages")(function* (
  grants: Grants,
  projectionStore: Pick<ProjectionStoreV2Shape, "getMessagesById">,
  source: WithheldWordsSource,
) {
  const withheld = new Set<MessageId>();
  const delivered = new Set(
    source.providerTurns.filter(isDeliveredProviderTurn).map((turn) => turn.runAttemptId),
  );
  // A run's message travels with its latest attempt, so a settled run without a delivered one
  // never sent it, whether it failed, was dropped, refused or was a restart steer.
  const unsent = source.runs
    .filter((run) => SETTLED.has(run.status) && !delivered.has(run.activeAttemptId))
    .map((run) => run.userMessageId);
  if (unsent.length === 0) return withheld;
  const loaded = new Map(source.messages?.map((message) => [message.id, message]));
  const missing = unsent.filter((messageId) => !loaded.has(messageId));
  const messages = [
    ...unsent.flatMap((messageId) => loaded.get(messageId) ?? []),
    ...(missing.length === 0
      ? []
      : (yield* projectionStore.getMessagesById(source.thread.id, missing, {
          sentByMember: true,
        })).values()),
  ];
  const allowed = new Map<string, boolean>();
  for (const message of messages) {
    const memberId = message.requestedByMemberId;
    if (memberId === undefined) continue;
    let mayRun = allowed.get(memberId);
    if (mayRun === undefined) {
      mayRun = yield* ProjectMemberGrants.memberMayRunProject(
        grants,
        memberId,
        source.thread.projectId,
      );
      allowed.set(memberId, mayRun);
    }
    if (!mayRun) withheld.add(message.id);
  }
  return withheld;
});

export const withoutWithheldMessages = <Item extends OrchestrationV2TurnItem>(
  items: ReadonlyArray<Item>,
  withheld: ReadonlySet<MessageId>,
): ReadonlyArray<Item> =>
  withheld.size === 0
    ? items
    : items.filter((item) => item.type !== "user_message" || !withheld.has(item.messageId));

/** Every thread whose withheld words the items could carry, such as a fork's parents. */
export const withheldMemberMessagesIn = Effect.fn("withheldMemberMessagesIn")(function* (
  grants: Grants,
  projectionStore: Pick<ProjectionStoreV2Shape, "getMessagesById" | "getThreadRecords">,
  threadIds: Iterable<OrchestrationV2TurnItem["threadId"]>,
) {
  const withheld = new Set<MessageId>();
  for (const threadId of new Set(threadIds)) {
    const source = yield* projectionStore
      .getThreadRecords(threadId, ["runs", "providerTurns"])
      .pipe(Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }));
    if (source === null) continue;
    for (const messageId of yield* withheldMemberMessages(grants, projectionStore, source)) {
      withheld.add(messageId);
    }
  }
  return withheld;
});

export const withoutWithheldMemberWords = Effect.fn("withoutWithheldMemberWords")(function* (
  grants: Grants,
  projectionStore: Pick<ProjectionStoreV2Shape, "getMessagesById" | "getThreadRecords">,
  items: ReadonlyArray<OrchestrationV2TurnItem>,
) {
  const threadIds = items.flatMap((item) => (item.type === "user_message" ? [item.threadId] : []));
  return withoutWithheldMessages(
    items,
    yield* withheldMemberMessagesIn(grants, projectionStore, threadIds),
  );
});

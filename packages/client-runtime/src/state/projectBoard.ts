import {
  type BoardPost,
  type BoardPostInput,
  type BoardStreamItem,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Stream from "effect/Stream";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import { shouldRetryThreadOutboxDelivery } from "./threadOutbox.ts";

/** A project's board as a client follows it: posts oldest first, each once. */
export interface BoardFeed {
  readonly posts: ReadonlyArray<BoardPost>;
  readonly hasOlder: boolean;
}

const EMPTY_FEED: BoardFeed = { posts: [], hasOlder: false };

const bySequence = (left: BoardPost, right: BoardPost) => left.sequence - right.sequence;

/** Puts posts into a feed, a later copy of a post replacing the earlier one. */
const mergeBoardPosts = (feed: BoardFeed, posts: ReadonlyArray<BoardPost>): BoardFeed => {
  if (posts.length === 0) return feed;
  const incoming = new Map(posts.map((post) => [post.postId, post]));
  const kept = feed.posts.filter((post) => !incoming.has(post.postId));
  return { ...feed, posts: [...kept, ...incoming.values()].sort(bySequence) };
};

const applyBoardStreamItem = (feed: BoardFeed, item: BoardStreamItem): BoardFeed =>
  item.kind === "page"
    ? mergeBoardPosts({ posts: feed.posts, hasOlder: item.page.hasOlder }, item.page.posts)
    : mergeBoardPosts(feed, [item.post]);

/** A post the client sent and the server has not acknowledged yet. */
export interface BoardOutboxEntry extends BoardPostInput {
  readonly state: "sending" | "waiting" | "failed";
}

/** Entries the feed already shows were stored, whether or not their acknowledgement arrived. */
export const settleBoardOutbox = <
  Entry extends Pick<BoardOutboxEntry, "projectId" | "clientPostId">,
>(
  outbox: ReadonlyArray<Entry>,
  posts: ReadonlyArray<BoardPost>,
): ReadonlyArray<Entry> => {
  if (outbox.length === 0) return outbox;
  const stored = new Set(posts.map((post) => `${post.projectId}:${post.clientPostId}`));
  const pending = outbox.filter((entry) => !stored.has(`${entry.projectId}:${entry.clientPostId}`));
  return pending.length === outbox.length ? outbox : pending;
};

/** A lost connection keeps the post to send again with the same client id; a refusal does not. */
export const shouldRetryBoardPost = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "_tag" in error &&
  error._tag !== "ProjectBoardError" &&
  shouldRetryThreadOutboxDelivery(error);

/** A project's board: its live feed, who can be mentioned, and posting. */
export function createProjectBoardEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    // A reconnect subscribes again and starts from a fresh page, so no post is missed.
    feed: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:project-board:feed",
      tag: WS_METHODS.projectBoardSubscribe,
      transform: (items) =>
        items.pipe(
          Stream.scan(() => EMPTY_FEED, applyBoardStreamItem),
          Stream.filter((feed) => feed !== EMPTY_FEED),
        ),
    }),
    participants: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:project-board:participants",
      tag: WS_METHODS.projectBoardParticipants,
    }),
    readOlder: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-board:read",
      tag: WS_METHODS.projectBoardRead,
    }),
    post: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-board:post",
      tag: WS_METHODS.projectBoardPost,
    }),
  };
}

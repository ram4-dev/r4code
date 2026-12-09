import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import type {
  BoardDeliveryStatus,
  BoardParticipantId,
  BoardPostId,
  ProjectId,
} from "@t3tools/contracts";

import { PersistenceSqlError } from "./Errors.ts";

export interface BoardDeliveryRecord {
  readonly recipient: BoardParticipantId;
  readonly name: string;
  readonly status: BoardDeliveryStatus;
}

export interface BoardPostRecord {
  readonly postId: BoardPostId;
  readonly sequence: number;
  readonly projectId: ProjectId;
  readonly clientPostId: string;
  readonly author: BoardParticipantId;
  readonly authorName: string;
  readonly text: string;
  readonly hop: number;
  /** The member whose words started this post's chain; agent wakes it causes run as theirs. */
  readonly requestedByMemberId: string | null;
  readonly createdAt: string;
  readonly deliveries: ReadonlyArray<BoardDeliveryRecord>;
}

export type NewBoardPost = Omit<BoardPostRecord, "sequence">;

/** Board posts and, per recipient, what each post did for them. */
export class ProjectBoardRepository extends Context.Service<
  ProjectBoardRepository,
  {
    /**
     * Stores a post and its deliveries in one transaction. A post its author already sent with the
     * same client id is returned as stored, with `created: false`.
     */
    readonly insert: (
      post: NewBoardPost,
    ) => Effect.Effect<
      { readonly post: BoardPostRecord; readonly created: boolean },
      PersistenceSqlError
    >;
    readonly get: (
      postId: BoardPostId,
    ) => Effect.Effect<Option.Option<BoardPostRecord>, PersistenceSqlError>;
    /** Oldest first. */
    readonly read: (input: {
      readonly projectId: ProjectId;
      readonly afterSequence?: number | undefined;
      readonly beforeSequence?: number | undefined;
      readonly limit: number;
    }) => Effect.Effect<
      { readonly posts: ReadonlyArray<BoardPostRecord>; readonly hasOlder: boolean },
      PersistenceSqlError
    >;
    readonly latestSequence: (projectId: ProjectId) => Effect.Effect<number, PersistenceSqlError>;
    readonly pendingPostIds: () => Effect.Effect<ReadonlyArray<BoardPostId>, PersistenceSqlError>;
    readonly setDeliveryStatus: (input: {
      readonly postId: BoardPostId;
      readonly recipient: BoardParticipantId;
      readonly status: BoardDeliveryStatus;
    }) => Effect.Effect<void, PersistenceSqlError>;
    /** The newest post that woke this recipient, which an answer from it continues. */
    readonly latestWake: (
      recipient: BoardParticipantId,
    ) => Effect.Effect<
      Option.Option<{ readonly hop: number; readonly requestedByMemberId: string | null }>,
      PersistenceSqlError
    >;
  }
>()("t3/persistence/ProjectBoard/ProjectBoardRepository") {}

interface PostRow {
  readonly sequence: number;
  readonly post_id: string;
  readonly project_id: string;
  readonly client_post_id: string;
  readonly author_id: string;
  readonly author_name: string;
  readonly text: string;
  readonly hop: number;
  readonly requested_by_member_id: string | null;
  readonly created_at: string;
}

interface DeliveryRow {
  readonly post_id: string;
  readonly recipient_id: string;
  readonly recipient_name: string;
  readonly status: BoardDeliveryStatus;
}

/** @public */
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const failed = (operation: string) => (cause: unknown) =>
    new PersistenceSqlError({ operation: `ProjectBoard.${operation}`, cause });

  const withDeliveries = Effect.fnUntraced(function* (rows: ReadonlyArray<PostRow>) {
    if (rows.length === 0) return [];
    const deliveries = yield* sql<DeliveryRow>`
      SELECT post_id, recipient_id, recipient_name, status FROM project_board_deliveries
      WHERE ${sql.in(
        "post_id",
        rows.map((row) => row.post_id),
      )}
      ORDER BY ordinal
    `;
    return rows.map((row): BoardPostRecord => ({
      postId: row.post_id as BoardPostId,
      sequence: Number(row.sequence),
      projectId: row.project_id as ProjectId,
      clientPostId: row.client_post_id,
      author: row.author_id as BoardParticipantId,
      authorName: row.author_name,
      text: row.text,
      hop: Number(row.hop),
      requestedByMemberId: row.requested_by_member_id,
      createdAt: row.created_at,
      deliveries: deliveries
        .filter((delivery) => delivery.post_id === row.post_id)
        .map((delivery) => ({
          recipient: delivery.recipient_id as BoardParticipantId,
          name: delivery.recipient_name,
          status: delivery.status,
        })),
    }));
  });

  const insert: ProjectBoardRepository["Service"]["insert"] = (post) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const inserted = yield* sql<{ readonly sequence: number }>`
            INSERT INTO project_board_posts (
              post_id, project_id, client_post_id, author_id, author_name, text, hop,
              requested_by_member_id, created_at
            ) VALUES (
              ${post.postId}, ${post.projectId}, ${post.clientPostId}, ${post.author},
              ${post.authorName}, ${post.text}, ${post.hop}, ${post.requestedByMemberId},
              ${post.createdAt}
            )
            ON CONFLICT (project_id, author_id, client_post_id) DO NOTHING
            RETURNING sequence
          `;
          const created = inserted.length > 0;
          if (created) {
            for (const [ordinal, delivery] of post.deliveries.entries()) {
              yield* sql`
                INSERT INTO project_board_deliveries (
                  post_id, recipient_id, recipient_name, ordinal, status
                ) VALUES (
                  ${post.postId}, ${delivery.recipient}, ${delivery.name}, ${ordinal},
                  ${delivery.status}
                )
              `;
            }
          }
          const rows = yield* sql<PostRow>`
            SELECT * FROM project_board_posts
            WHERE project_id = ${post.projectId} AND author_id = ${post.author}
              AND client_post_id = ${post.clientPostId}
          `;
          const [stored] = yield* withDeliveries(rows);
          return { post: stored!, created };
        }),
      )
      .pipe(Effect.mapError(failed("insert")));

  const get: ProjectBoardRepository["Service"]["get"] = (postId) =>
    sql<PostRow>`SELECT * FROM project_board_posts WHERE post_id = ${postId}`.pipe(
      Effect.flatMap(withDeliveries),
      Effect.map((posts) => Option.fromNullishOr(posts[0])),
      Effect.mapError(failed("get")),
    );

  const read: ProjectBoardRepository["Service"]["read"] = Effect.fn("ProjectBoard.read")(
    function* (input) {
      const rows =
        input.afterSequence !== undefined
          ? yield* sql<PostRow>`
              SELECT * FROM project_board_posts
              WHERE project_id = ${input.projectId} AND sequence > ${input.afterSequence}
              ORDER BY sequence ASC LIMIT ${input.limit}
            `
          : (yield* sql<PostRow>`
              SELECT * FROM project_board_posts
              WHERE project_id = ${input.projectId}
                AND sequence < ${input.beforeSequence ?? Number.MAX_SAFE_INTEGER}
              ORDER BY sequence DESC LIMIT ${input.limit}
            `).toReversed();
      const first = rows[0];
      const older =
        first === undefined
          ? []
          : yield* sql<{ readonly found: number }>`
              SELECT 1 AS found FROM project_board_posts
              WHERE project_id = ${input.projectId} AND sequence < ${first.sequence} LIMIT 1
            `;
      return { posts: yield* withDeliveries(rows), hasOlder: older.length > 0 };
    },
    Effect.mapError(failed("read")),
  );

  const latestSequence: ProjectBoardRepository["Service"]["latestSequence"] = (projectId) =>
    sql<{ readonly sequence: number | null }>`
      SELECT MAX(sequence) AS sequence FROM project_board_posts WHERE project_id = ${projectId}
    `.pipe(
      Effect.map((rows) => Number(rows[0]?.sequence ?? 0)),
      Effect.mapError(failed("latestSequence")),
    );

  const pendingPostIds: ProjectBoardRepository["Service"]["pendingPostIds"] = () =>
    sql<{ readonly post_id: string }>`
      SELECT DISTINCT d.post_id FROM project_board_deliveries d
      JOIN project_board_posts p ON p.post_id = d.post_id
      WHERE d.status = 'pending'
      ORDER BY p.sequence
    `.pipe(
      Effect.map((rows) => rows.map((row) => row.post_id as BoardPostId)),
      Effect.mapError(failed("pendingPostIds")),
    );

  const setDeliveryStatus: ProjectBoardRepository["Service"]["setDeliveryStatus"] = (input) =>
    sql`
      UPDATE project_board_deliveries SET status = ${input.status}
      WHERE post_id = ${input.postId} AND recipient_id = ${input.recipient}
    `.pipe(Effect.asVoid, Effect.mapError(failed("setDeliveryStatus")));

  const latestWake: ProjectBoardRepository["Service"]["latestWake"] = (recipient) =>
    sql<{ readonly hop: number; readonly requested_by_member_id: string | null }>`
      SELECT p.hop, p.requested_by_member_id FROM project_board_deliveries d
      JOIN project_board_posts p ON p.post_id = d.post_id
      WHERE d.recipient_id = ${recipient} AND d.status = 'woken'
      ORDER BY p.sequence DESC LIMIT 1
    `.pipe(
      Effect.map((rows) =>
        Option.fromNullishOr(rows[0]).pipe(
          Option.map((row) => ({
            hop: Number(row.hop),
            requestedByMemberId: row.requested_by_member_id,
          })),
        ),
      ),
      Effect.mapError(failed("latestWake")),
    );

  return {
    insert,
    get,
    read,
    latestSequence,
    pendingPostIds,
    setDeliveryStatus,
    latestWake,
  } satisfies ProjectBoardRepository["Service"];
});

export const layer = Layer.effect(ProjectBoardRepository, make);

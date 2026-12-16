import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

export class WorkflowHookNotFoundError extends Schema.TaggedError<WorkflowHookNotFoundError>()(
  "WorkflowHookNotFoundError",
  { workflow: Schema.String, hook: Schema.String },
) {
  override get message(): string {
    return `No webhook hook ${this.hook} is registered for workflow ${this.workflow}.`;
  }
}

export class WorkflowHookRotationFailedError extends Schema.TaggedError<WorkflowHookRotationFailedError>()(
  "WorkflowHookRotationFailedError",
  {},
) {
  override get message(): string {
    return "Could not rotate workflow hook tokens.";
  }
}

const failed = () => new WorkflowHookRotationFailedError();

/** Owns the workflow_hooks table: the source of truth for hook bearer tokens. */
export class WorkflowHookTokens extends Context.Service<
  WorkflowHookTokens,
  {
    /** The hook's persisted token, inserting a fresh one only when it has no row yet. */
    readonly ensure: (hookId: string) => Effect.Effect<string, WorkflowHookRotationFailedError>;
    /** The hook's persisted token, or none when it has no row or its row is unreadable. */
    readonly current: (
      hookId: string,
    ) => Effect.Effect<Option.Option<string>, WorkflowHookRotationFailedError>;
    /** Replaces one row atomically; false when there was no row to update. */
    readonly replace: (
      hookId: string,
      token: string,
    ) => Effect.Effect<boolean, WorkflowHookRotationFailedError>;
    /** Generates a fresh 32-byte base64url token. */
    readonly fresh: Effect.Effect<string, WorkflowHookRotationFailedError>;
    /** Replaces every persisted row with fresh distinct tokens in one transaction. */
    readonly rotateAll: Effect.Effect<void, WorkflowHookRotationFailedError>;
  }
>()("t3/workflows/WorkflowHookTokens") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;

  const fresh = random.randomBytes(32).pipe(
    Effect.map((bytes) => Buffer.from(bytes).toString("base64url")),
    Effect.mapError(() => failed()),
  );

  const ensure: WorkflowHookTokens["Service"]["ensure"] = Effect.fn("WorkflowHookTokens.ensure")(
    function* (hookId) {
      return yield* Effect.gen(function* () {
        const candidate = yield* random
          .randomBytes(32)
          .pipe(Effect.map((bytes) => Buffer.from(bytes).toString("base64url")));
        yield* sql`
          INSERT INTO workflow_hooks (hook_id, token) VALUES (${hookId}, ${candidate})
          ON CONFLICT (hook_id) DO NOTHING
        `;
        const rows = yield* sql<{ token: string }>`
          SELECT token FROM workflow_hooks WHERE hook_id = ${hookId}
        `;
        const token = rows[0]?.token;
        if (token === undefined || token.length === 0) return yield* failed();
        return token;
      }).pipe(Effect.mapError(() => failed()));
    },
  );

  const current: WorkflowHookTokens["Service"]["current"] = Effect.fn("WorkflowHookTokens.current")(
    function* (hookId) {
      return yield* Effect.gen(function* () {
        const rows = yield* sql<{ token: string }>`
        SELECT token FROM workflow_hooks WHERE hook_id = ${hookId}
      `;
        const token = rows[0]?.token;
        return token === undefined || token.length === 0
          ? Option.none<string>()
          : Option.some(token);
      }).pipe(Effect.mapError(() => failed()));
    },
  );

  const replace: WorkflowHookTokens["Service"]["replace"] = Effect.fn("WorkflowHookTokens.replace")(
    function* (hookId, token) {
      return yield* Effect.gen(function* () {
        const rows = yield* sql<{ hook_id: string }>`
        UPDATE workflow_hooks SET token = ${token} WHERE hook_id = ${hookId} RETURNING hook_id
      `;
        return rows.length > 0;
      }).pipe(Effect.mapError(() => failed()));
    },
  );

  const rotateAll = Effect.fn("WorkflowHookTokens.rotateAll")(function* () {
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql<{ hook_id: string }>`
          SELECT hook_id FROM workflow_hooks ORDER BY hook_id
        `;
          const used = new Set<string>();
          for (const row of rows) {
            let token = yield* fresh;
            while (used.has(token)) {
              token = yield* fresh;
            }
            used.add(token);
            const updated = yield* sql<{ hook_id: string }>`
            UPDATE workflow_hooks SET token = ${token} WHERE hook_id = ${row.hook_id}
            RETURNING hook_id
          `;
            if (updated.length === 0) return yield* failed();
          }
        }),
      )
      .pipe(Effect.mapError(() => failed()));
  });

  return WorkflowHookTokens.of({
    ensure,
    current,
    replace,
    fresh,
    rotateAll: rotateAll(),
  });
});

export const layer = Layer.effect(WorkflowHookTokens, make);

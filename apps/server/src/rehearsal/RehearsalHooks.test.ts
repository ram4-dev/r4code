import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentHttpApi, EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Etag from "effect/http/Etag";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as HeldHooksWaker from "../relay/HeldHooksWaker.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as RelayDeliveryProof from "../scheduledTasks/RelayDeliveryProof.ts";
import { WEBHOOK_MAX_BODY_BYTES } from "../scheduledTasks/webhookRoute.ts";
import * as WebhookRoute from "../scheduledTasks/webhookRoute.ts";
import * as Workflows from "../workflows/Workflows.ts";
import { makeRehearsalPolicy, RehearsalPolicy } from "./RehearsalPolicy.ts";

class WebhookTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.webhooks) {}
const environmentId = EnvironmentId.make("env-rehearsal");

const handlerFor = (input: {
  readonly active: boolean;
  readonly onTrigger?: () => Effect.Effect<ScheduledTaskService.WebhookTriggerResult>;
  readonly onDeliver?: () => Effect.Effect<Option.Option<{ readonly runId: string }>>;
  readonly onVerifyRelay?: () => Effect.Effect<
    Option.Option<{ readonly deliveryId: string; readonly receivedAt: string }>
  >;
}) => {
  const policy = makeRehearsalPolicy({
    active: input.active,
    homeDir: "/tmp/r4code-rehearsal-home",
  });
  const workflows = Layer.mock(Workflows.Workflows)({
    deliver: () => input.onDeliver?.() ?? Effect.die("workflow deliver must not run in rehearsal"),
  });
  const scheduledTasks = Layer.mock(ScheduledTaskService.ScheduledTaskService)({
    triggerWebhook: () =>
      input.onTrigger?.() ?? Effect.die("scheduled task webhook must not run in rehearsal"),
  });
  const relayProof = Layer.mock(RelayDeliveryProof.RelayDeliveryProof)({
    verify: () =>
      input.onVerifyRelay?.() ?? Effect.die("relay proof must not be checked in rehearsal"),
  });
  return HttpRouter.toWebHandler(
    HttpApiBuilder.layer(WebhookTestApi).pipe(
      Layer.provide(WebhookRoute.layer),
      Layer.provide(relayProof),
      Layer.provide(scheduledTasks),
      Layer.provide([workflows, ManagedPolicy.layerTest()]),
      Layer.provide(Layer.succeed(RehearsalPolicy, RehearsalPolicy.of(policy))),
      Layer.provide(
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(environmentId),
        }),
      ),
      Layer.provide(
        HttpPlatform.layer.pipe(
          Layer.provideMerge(NodeServices.layer),
          Layer.provideMerge(Etag.layerWeak),
        ),
      ),
      Layer.provide([NodeServices.layer, PlatformNodeCrypto.layerSignature]),
    ),
    { disableLogger: true },
  );
};

const post = (path: string, body: string, headers: Record<string, string> = {}) =>
  new Request(`http://env.local${path}`, { method: "POST", body, headers });

describe("rehearsal webhook and hook routes", () => {
  it.live(
    "refuses scheduled-task webhook deliveries with 403 before body, relay, or token work",
    () =>
      Effect.gen(function* () {
        let calls = 0;
        const never = () => {
          calls += 1;
          return Effect.die("route work must not run in rehearsal");
        };
        const { handler, dispose } = handlerFor({
          active: true,
          onTrigger: never,
          onDeliver: never,
          onVerifyRelay: never,
        });
        const normal = yield* Effect.promise(() =>
          handler(
            post("/api/hooks/task-1/token", "{}", {
              "x-t3-relay-delivery-id": "relay-1",
              "x-t3-relay-received-at": "2026-10-04T10:00:00.000Z",
              "x-t3-relay-delivery": "forged",
            }),
          ),
        );
        expect(normal.status).toBe(403);
        expect(normal.headers.get("x-t3-hook-outcome")).toBe("rehearsal_mode");
        expect(yield* Effect.promise(() => normal.json())).toEqual({ error: "rehearsal_mode" });

        const oversized = yield* Effect.promise(() =>
          handler(post("/api/hooks/task-1/token", "x".repeat(WEBHOOK_MAX_BODY_BYTES + 10))),
        );
        expect(oversized.status).toBe(403);
        expect(calls).toBe(0);
        yield* Effect.promise(() => dispose());
      }),
  );

  it.live("refuses workflow hook deliveries with 403 before relay, signature, or run work", () =>
    Effect.gen(function* () {
      let calls = 0;
      const never = () => {
        calls += 1;
        return Effect.die("hook work must not run in rehearsal");
      };
      const { handler, dispose } = handlerFor({
        active: true,
        onTrigger: never,
        onDeliver: never,
        onVerifyRelay: never,
      });
      const response = yield* Effect.promise(() =>
        handler(post("/api/hooks/wf-inbound.push/token", "hello", { "x-delivery": "d1" })),
      );
      expect(response.status).toBe(403);
      expect(response.headers.get("x-t3-hook-outcome")).toBe("rehearsal_mode");
      expect(yield* Effect.promise(() => response.json())).toEqual({ error: "rehearsal_mode" });
      expect(calls).toBe(0);
      yield* Effect.promise(() => dispose());
    }),
  );

  it.live("keeps normal-mode scheduled-task webhook routing unchanged", () =>
    Effect.gen(function* () {
      let triggers = 0;
      let proofs = 0;
      const { handler, dispose } = handlerFor({
        active: false,
        onTrigger: () => {
          triggers += 1;
          return Effect.succeed({ _tag: "not_found" as const });
        },
        onVerifyRelay: () => {
          proofs += 1;
          return Effect.succeedNone;
        },
      });
      const response = yield* Effect.promise(() => handler(post("/api/hooks/task-1/token", "{}")));
      expect(response.status).toBe(404);
      expect(triggers).toBe(1);
      expect(proofs).toBe(1);
      yield* Effect.promise(() => dispose());
    }),
  );

  it("does not wake relay-held hooks in rehearsal", () => {
    const rehearsal = makeRehearsalPolicy({ active: true, homeDir: "/tmp/r4code-home" });
    const normal = makeRehearsalPolicy({ active: false, homeDir: "/tmp/r4code-home" });

    expect(
      HeldHooksWaker.shouldWakeHeldHooks(rehearsal, {
        holdWebhooksWhileOffline: true,
        hasConnection: true,
      }),
    ).toBe(false);
    expect(
      HeldHooksWaker.shouldWakeHeldHooks(normal, {
        holdWebhooksWhileOffline: true,
        hasConnection: true,
      }),
    ).toBe(true);
    expect(
      HeldHooksWaker.shouldWakeHeldHooks(normal, {
        holdWebhooksWhileOffline: false,
        hasConnection: true,
      }),
    ).toBe(false);
    expect(
      HeldHooksWaker.shouldWakeHeldHooks(normal, {
        holdWebhooksWhileOffline: true,
        hasConnection: false,
      }),
    ).toBe(false);
  });
});

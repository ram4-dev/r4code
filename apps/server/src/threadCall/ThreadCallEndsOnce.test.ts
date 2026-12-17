import { assert, describe, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import * as Socket from "effect/socket/Socket";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as OpenAiRealtimeVoice from "./OpenAiRealtimeVoice.ts";
import {
  collect,
  makeHarness,
  openCall,
  owner,
  projectId,
  threadId,
} from "./ThreadCallService.testkit.ts";

const voiceInput = {
  threadId: ThreadId.make("thread-voice"),
  apiKey: Redacted.make("sk-test"),
  offerSdp: "offer",
  instructions: "be brief",
};

const voiceLayer = (client: HttpClient.HttpClient) =>
  OpenAiRealtimeVoice.layer.pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
    Layer.provide(
      Layer.succeed(Socket.WebSocketConstructor)(() => {
        throw new Error("unexpected WebSocket connection");
      }),
    ),
  );

const startVoice = (client: HttpClient.HttpClient) =>
  Effect.gen(function* () {
    const voice = yield* OpenAiRealtimeVoice.OpenAiRealtimeVoice;
    return yield* voice.start(voiceInput);
  }).pipe(Effect.provide(voiceLayer(client)));

describe("thread calls end once", () => {
  it.effect("a 201 with an empty answer hangs the call up once", () =>
    Effect.gen(function* () {
      const requests: Array<string> = [];
      const client = HttpClient.make((request) => {
        requests.push(`${request.method} ${new URL(request.url).pathname}`);
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new URL(request.url).pathname === "/v1/realtime/calls"
              ? new Response("", {
                  status: 201,
                  headers: { location: "/v1/realtime/calls/rtc_123" },
                })
              : new Response("", { status: 200 }),
          ),
        );
      });

      const error = yield* startVoice(client).pipe(Effect.flip);
      if (error._tag !== "ThreadCallError") throw new Error(`unexpected ${error._tag}`);
      assert.strictEqual(error.reason, "negotiation-failed");
      assert.deepStrictEqual(requests, [
        "POST /v1/realtime/calls",
        "POST /v1/realtime/calls/rtc_123/hangup",
      ]);
    }),
  );

  it.effect("interrupting the answer read still hangs the call up", () =>
    Effect.gen(function* () {
      const requests: Array<string> = [];
      const reading = yield* Deferred.make<void>();
      const client = HttpClient.make((request) => {
        requests.push(`${request.method} ${new URL(request.url).pathname}`);
        if (new URL(request.url).pathname !== "/v1/realtime/calls") {
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response("", { status: 200 })),
          );
        }
        const body = new ReadableStream<Uint8Array>({
          pull: () => {
            Deferred.doneUnsafe(reading, Effect.void);
            return new Promise(() => {});
          },
        });
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(body, {
              status: 201,
              headers: { location: "/v1/realtime/calls/rtc_123" },
            }),
          ),
        );
      });

      const fiber = yield* Effect.forkChild(startVoice(client));
      yield* Deferred.await(reading);
      yield* Fiber.interrupt(fiber);

      assert.deepStrictEqual(requests, [
        "POST /v1/realtime/calls",
        "POST /v1/realtime/calls/rtc_123/hangup",
      ]);
    }),
  );

  it.effect("a hangup ends the call once and stops the provider once", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { service, native } = yield* makeHarness();
        const { callId, answerSdp } = yield* service.start({ threadId, offerSdp: "offer" }, owner);
        assert.strictEqual(answerSdp, "answer-sdp");
        assert.deepStrictEqual(native.offers, ["offer"]);
        const events = yield* collect(service.watch({ threadId, callId }, owner));
        yield* service.hangup({ threadId, callId }, owner);
        assert.deepStrictEqual(yield* Fiber.join(events), [
          { type: "live" },
          { type: "ended", reason: "hangup" },
        ]);
        assert.strictEqual(native.stops, 1);
        const again = yield* service.hangup({ threadId, callId }, owner).pipe(Effect.flip);
        assert.strictEqual(again.reason, "not-found");
        assert.strictEqual(native.stops, 1);
      }),
    ),
  );

  it.effect(
    "a provider stop that dies during hangup still ends the call and frees the thread",
    () =>
      Effect.gen(function* () {
        const { native } = yield* Effect.scoped(
          Effect.gen(function* () {
            const { service, native } = yield* makeHarness({ stopFailsOnce: true });
            const { callId } = yield* service.start({ threadId, offerSdp: "offer" }, owner);
            const events = yield* collect(service.watch({ threadId, callId }, owner));
            const exit = yield* Effect.exit(service.hangup({ threadId, callId }, owner));
            assert.strictEqual(Exit.isFailure(exit), true);
            assert.deepStrictEqual(yield* Fiber.join(events), [
              { type: "live" },
              { type: "ended", reason: "hangup" },
            ]);
            assert.strictEqual(native.stops, 1);
            const again = yield* service.hangup({ threadId, callId }, owner).pipe(Effect.flip);
            assert.strictEqual(again.reason, "not-found");
            assert.strictEqual(native.stops, 1);
            yield* service.start({ threadId, offerSdp: "again" }, owner);
            assert.strictEqual(native.starts, 2);
            return { native };
          }),
        );
        assert.strictEqual(native.stops, 2);
      }),
  );

  it.effect("closing the service stops every call still active, once", () =>
    Effect.gen(function* () {
      const { native } = yield* Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeHarness();
          yield* harness.service.start({ threadId, offerSdp: "offer" }, owner);
          assert.strictEqual(harness.native.stops, 0);
          return harness;
        }),
      );
      assert.strictEqual(native.stops, 1);
    }),
  );

  it.effect("a call still negotiating when the service closes is stopped, not orphaned", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        const { service, lent, negotiation } = yield* makeHarness({
          scope,
          openai: true,
          voiceGated: true,
        });
        const starting = yield* service
          .start({ threadId, offerSdp: "offer" }, owner)
          .pipe(Effect.flip, Effect.forkChild);
        yield* Deferred.await(negotiation.entered);
        yield* Scope.close(scope, Exit.void);
        yield* Deferred.succeed(negotiation.release, undefined);
        assert.strictEqual((yield* Fiber.join(starting)).reason, "not-found");
        assert.strictEqual(lent.stops, 1);
        const fresh = yield* makeHarness();
        yield* fresh.service.start({ threadId, offerSdp: "offer" }, owner);
        assert.strictEqual(fresh.native.starts, 1);
      }),
    ),
  );

  it.effect("one call per thread, on a conversation whose session supports calls", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { service } = yield* makeHarness();
        yield* service.start({ threadId, offerSdp: "offer" }, owner);
        const busy = yield* service
          .start({ threadId, offerSdp: "offer" }, { kind: "member", memberId: "ana" })
          .pipe(Effect.flip);
        assert.strictEqual(busy.reason, "busy");

        const unsupported = yield* (yield* makeHarness({ realtime: false })).service
          .start({ threadId, offerSdp: "offer" }, owner)
          .pipe(Effect.flip);
        assert.strictEqual(unsupported.reason, "provider-unsupported");
        const noConversation = yield* (yield* makeHarness({ conversation: false })).service
          .start({ threadId, offerSdp: "offer" }, owner)
          .pipe(Effect.flip);
        assert.strictEqual(noConversation.reason, "session-stopped");
      }),
    ),
  );

  it.effect.each(["closed", "error"] as const)(
    "the provider ending the call (%s) frees the thread, and only an error still sends a stop",
    (outcome) =>
      Effect.scoped(
        Effect.gen(function* () {
          const { service, native, providerClosed } = yield* makeHarness();
          const { callId } = yield* service.start({ threadId, offerSdp: "offer" }, owner);
          const events = yield* collect(service.watch({ threadId, callId }, owner));
          yield* Deferred.succeed(providerClosed, outcome);
          assert.deepStrictEqual(yield* Fiber.join(events), [
            { type: "live" },
            { type: "ended", reason: outcome === "error" ? "provider-error" : "provider-closed" },
          ]);
          assert.strictEqual(native.stops, outcome === "error" ? 1 : 0);
          yield* service.start({ threadId, offerSdp: "again" }, owner);
          assert.strictEqual(native.starts, 2);
        }),
      ),
  );

  it.effect("a member who loses the thread is hung up at once, once", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { service, native, changeGrants } = yield* makeHarness();
        const { callId } = yield* service.start(
          { threadId, offerSdp: "offer" },
          { kind: "member", memberId: "ana" },
        );
        const events = yield* collect(
          service.watch({ threadId, callId }, { kind: "member", memberId: "ana" }),
        );
        yield* changeGrants("ana", new Map([[projectId, "editor"]]));
        yield* Effect.yieldNow;
        assert.strictEqual(native.stops, 0);
        yield* changeGrants("ana", new Map([[projectId, "viewer"]]));
        assert.deepStrictEqual(yield* Fiber.join(events), [
          { type: "live" },
          { type: "ended", reason: "access-revoked" },
        ]);
        assert.strictEqual(native.stops, 1);
      }),
    ),
  );

  it.effect.each([
    { code: 1000, reason: "provider-closed", hangups: 0 },
    { code: 1006, reason: "provider-error", hangups: 1 },
  ] as const)("the real sideband maps a close with code %s to %s", ({ code, reason, hangups }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { service, sockets, providerRequests } = yield* makeHarness({
          voice: "real",
        });
        const { call, socket } = yield* openCall(
          service.start({ threadId, offerSdp: "offer" }, owner),
          sockets,
        );
        const events = yield* collect(service.watch({ threadId, callId: call.callId }, owner));
        socket.close(code);
        assert.deepStrictEqual(yield* Fiber.join(events), [
          { type: "live" },
          { type: "ended", reason },
        ]);
        if (hangups > 0) yield* Effect.yieldNow;
        assert.deepStrictEqual(
          providerRequests.filter((request) => request.endsWith("/hangup")),
          hangups === 0 ? [] : ["POST /v1/realtime/calls/rtc_1/hangup"],
        );
      }),
    ),
  );
});

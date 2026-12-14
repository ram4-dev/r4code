import { assert, describe, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Socket from "effect/socket/Socket";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as OpenAiRealtimeVoice from "./OpenAiRealtimeVoice.ts";

const input = {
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

/** Starts a call on a fake provider, which records the method and path of every request. */
const start = (client: HttpClient.HttpClient) =>
  Effect.gen(function* () {
    const voice = yield* OpenAiRealtimeVoice.OpenAiRealtimeVoice;
    return yield* voice.start(input);
  }).pipe(Effect.provide(voiceLayer(client)));

describe("OpenAiRealtimeVoice", () => {
  it("a quoted result blocks until the person speaks, then the next one blocks again", () => {
    const contamination = OpenAiRealtimeVoice.makeContamination();
    assert.isFalse(contamination.blocked());
    contamination.quoted();
    assert.isTrue(contamination.blocked());
    contamination.heard();
    assert.isFalse(contamination.blocked());
    contamination.quoted();
    assert.isTrue(contamination.blocked());
    assert.isFalse(OpenAiRealtimeVoice.makeContamination().blocked());
  });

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

      const error = yield* start(client).pipe(Effect.flip);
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
      // The answer body never arrives, so the read only ends by interruption.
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

      const fiber = yield* Effect.forkChild(start(client));
      yield* Deferred.await(reading);
      yield* Fiber.interrupt(fiber);

      assert.deepStrictEqual(requests, [
        "POST /v1/realtime/calls",
        "POST /v1/realtime/calls/rtc_123/hangup",
      ]);
    }),
  );
});

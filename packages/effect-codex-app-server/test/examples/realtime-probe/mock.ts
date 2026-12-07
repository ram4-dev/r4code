// @effect-diagnostics nodeBuiltinImport:off - NodeHttpServer.make takes a node:http server factory.
import * as NodeHttp from "node:http";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

export type MockScenario = "ok" | "denied";

const MOCK_ANSWER_SDP =
  "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=mock-answer\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";

const acceptCall = HttpServerResponse.text(MOCK_ANSWER_SDP, {
  status: 201,
  contentType: "application/sdp",
  headers: { location: "/v1/realtime/calls/rtc_mock" },
});

/** A plan rejection whose body and headers carry every secret shape the report must redact. */
const denyCall = HttpServerResponse.jsonUnsafe(
  {
    error: {
      message:
        "Realtime voice is not available for this account. req_abc123 Bearer sk-live-test owner@example.com",
      code: "plan_required",
    },
  },
  { status: 403, headers: { "cf-ray": "8f00test-EZE" } },
);

/** Keeps the sideband websocket open until the app-server closes it. */
const acceptSideband = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const socket = yield* request.upgrade;
  const reader = yield* socket.reader;
  yield* reader.pull.pipe(Effect.forever, Effect.ignore);
  return HttpServerResponse.empty();
});

/** Stands in for OpenAI's `/realtime/calls` and sideband on 127.0.0.1; returns its port. */
export const startMock = Effect.fn("RealtimeProbe.startMock")(function* (scenario: MockScenario) {
  const server = yield* NodeHttpServer.make(() => NodeHttp.createServer(), {
    host: "127.0.0.1",
    port: 0,
  });
  const app = yield* HttpRouter.toHttpEffect(
    Layer.mergeAll(
      HttpRouter.add(
        "POST",
        "/v1/realtime/calls",
        Effect.succeed(scenario === "ok" ? acceptCall : denyCall),
      ),
      HttpRouter.add("GET", "/v1/realtime", acceptSideband),
    ),
  );
  yield* server.serve(app);
  if (server.address._tag === "UnixPathAddress") {
    return yield* Effect.die("the mock must listen on TCP");
  }
  return server.address.port;
});

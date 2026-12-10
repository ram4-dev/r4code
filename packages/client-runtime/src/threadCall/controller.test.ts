import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  ThreadCallController,
  type ThreadCallFollower,
  type ThreadCallMediaConnection,
  ThreadCallMediaError,
  type ThreadCallStartOutcome,
} from "./controller.ts";

const target = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };

function harness(options?: {
  readonly mediaError?: ThreadCallMediaError;
  readonly outcome?: ThreadCallStartOutcome;
  readonly answerAfter?: Promise<void>;
}) {
  const log: Array<string> = [];
  let onConnection: (state: ThreadCallMediaConnection) => void = () => {};
  let follower: ThreadCallFollower | null = null;
  const controller = new ThreadCallController({
    now: () => 1_000,
    media: {
      open: async (listener) => {
        if (options?.mediaError) throw options.mediaError;
        onConnection = listener;
        return {
          offerSdp: "offer",
          accept: async (answer) => void log.push(`accept:${answer}`),
          setMuted: (muted) => void log.push(`muted:${muted}`),
          interrupt: () => void log.push("interrupt"),
          close: () => void log.push("close"),
        };
      },
    },
    transport: {
      start: async (_target, offer) => {
        log.push(`start:${offer}`);
        await options?.answerAfter;
        return options?.outcome ?? { ok: true, callId: "call-1", answerSdp: "answer" };
      },
      hangup: async (_target, callId) => void log.push(`hangup:${callId}`),
      follow: (_target, callId, next) => {
        log.push(`follow:${callId}`);
        follower = next;
        return () => void log.push("unfollow");
      },
    },
  });
  return {
    controller,
    log,
    media: (state: ThreadCallMediaConnection) => onConnection(state),
    server: () => {
      if (follower === null) throw new Error("not following");
      return follower;
    },
  };
}

describe("ThreadCallController", () => {
  it("goes live once the media and the server both are, and survives a reconnect", async () => {
    const { controller, log, media, server } = harness();
    await controller.start(target);
    expect(controller.getSnapshot().phase).toBe("connecting");
    expect(log).toEqual(["start:offer", "accept:answer", "follow:call-1"]);
    server().event({ type: "live" });
    expect(controller.getSnapshot().phase).toBe("connecting");
    media("connected");
    expect(controller.getSnapshot()).toMatchObject({ phase: "in-call", connectedAt: 1_000 });

    media("disconnected");
    expect(controller.getSnapshot().phase).toBe("reconnecting");
    media("connected");
    server().online(false);
    expect(controller.getSnapshot().phase).toBe("reconnecting");
    server().online(true);
    expect(controller.getSnapshot()).toMatchObject({ phase: "in-call", connectedAt: 1_000 });
  });

  it("shows who speaks and what the voice sent to the thread, as the server reports it", async () => {
    const { controller, media, server } = harness({
      outcome: { ok: true, callId: "call-1", answerSdp: "answer", voice: "openai" },
    });
    await controller.start(target);
    expect(controller.getSnapshot()).toMatchObject({ voice: "openai", tasks: [] });
    const task = { messageId: MessageId.make("voice:call-1:tool-1"), status: "running" } as const;
    server().event({ type: "live", tasks: [task] });
    media("connected");
    expect(controller.getSnapshot()).toMatchObject({ phase: "in-call", tasks: [task] });
    server().event({ type: "live", tasks: [{ ...task, status: "completed" }] });
    expect(controller.getSnapshot()).toMatchObject({ tasks: [{ status: "completed" }] });
  });

  it("mutes and interrupts without hanging up or touching the server", async () => {
    const { controller, log, media, server } = harness();
    await controller.start(target);
    server().event({ type: "live" });
    media("connected");
    log.length = 0;
    controller.setMuted(true);
    controller.interrupt();
    expect(controller.getSnapshot()).toMatchObject({ phase: "in-call", muted: true });
    expect(log).toEqual(["muted:true", "interrupt"]);
  });

  it("hangs up once, then can be dismissed", async () => {
    const { controller, log, media, server } = harness();
    await controller.start(target);
    server().event({ type: "live" });
    media("connected");
    log.length = 0;
    controller.hangup();
    controller.hangup();
    expect(controller.getSnapshot()).toMatchObject({ phase: "ended", cause: "hangup" });
    expect(log).toEqual(["unfollow", "close", "hangup:call-1"]);
    controller.dismiss();
    expect(controller.getSnapshot().phase).toBe("idle");
  });

  it("hangs up a call the server only answers after the person hung up", async () => {
    let answer = () => {};
    const { controller, log } = harness({
      answerAfter: new Promise<void>((resolve) => (answer = resolve)),
    });
    const started = controller.start(target);
    await Promise.resolve();
    expect(log).toEqual(["start:offer"]);
    controller.hangup();
    answer();
    await started;
    expect(controller.getSnapshot()).toMatchObject({ phase: "ended", cause: "hangup" });
    expect(log).toEqual(["start:offer", "close", "hangup:call-1"]);
  });

  it("releases the microphone when hung up before it opened, and never calls", async () => {
    const { controller, log } = harness();
    const started = controller.start(target);
    controller.hangup();
    await started;
    expect(log).toEqual(["close"]);
  });

  it("shows no access for a refused microphone, thread or account", async () => {
    const mic = harness({ mediaError: new ThreadCallMediaError({ kind: "microphone-denied" }) });
    await mic.controller.start(target);
    expect(mic.controller.getSnapshot()).toMatchObject({ phase: "no-access", cause: "microphone" });
    expect(mic.log).toEqual([]);

    const thread = harness({ outcome: { ok: false, reason: "no-access" } });
    await thread.controller.start(target);
    expect(thread.controller.getSnapshot()).toMatchObject({ phase: "no-access", cause: "thread" });

    const account = harness({ outcome: { ok: false, reason: "provider-denied" } });
    await account.controller.start(target);
    expect(account.controller.getSnapshot()).toMatchObject({
      phase: "no-access",
      cause: "account",
    });
    expect(account.log).toEqual(["start:offer", "close"]);
  });

  it("ends on the server's word or a failed network path", async () => {
    const ended = harness();
    await ended.controller.start(target);
    ended.server().event({ type: "ended", reason: "access-revoked" });
    expect(ended.controller.getSnapshot()).toMatchObject({
      phase: "ended",
      cause: "access-revoked",
    });
    expect(ended.log.slice(-2)).toEqual(["unfollow", "close"]);

    const failed = harness();
    await failed.controller.start(target);
    failed.media("failed");
    expect(failed.controller.getSnapshot()).toMatchObject({ phase: "ended", cause: "network" });
    expect(failed.log.slice(-1)).toEqual(["hangup:call-1"]);

    const lost = harness();
    await lost.controller.start(target);
    lost.server().lost();
    expect(lost.controller.getSnapshot()).toMatchObject({ phase: "ended", cause: "disconnected" });
  });
});

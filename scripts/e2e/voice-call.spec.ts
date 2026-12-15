import type { WebSocketRoute } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import type { FakeCallState } from "./realtime-control.ts";
import {
  closeFakeSideband,
  emitFakeBrowser,
  emitFakeSideband,
  fakeRealtimeState,
  fakeToolCall,
  latestFakeCall,
  resetFakeRealtime,
} from "./realtime-control.ts";
import { seedIdleThread } from "./server-api.ts";
import type { E2eState } from "./state.ts";
import { openVoicePage, voiceScenarioWav } from "./voice-media.ts";

type Voice = Awaited<ReturnType<typeof openVoicePage>>;

function frameItem(frame: unknown): Record<string, unknown> | undefined {
  if (typeof frame !== "object" || frame === null || !("item" in frame)) {
    return undefined;
  }
  const item = frame.item;
  return typeof item === "object" && item !== null ? (item as Record<string, unknown>) : undefined;
}

function conversationItemFrames(call: FakeCallState) {
  return call.sidebandFrames.filter((entry) => entry.type === "conversation.item.create");
}

function hasConversationItemText(call: FakeCallState, text: string): boolean {
  return conversationItemFrames(call).some((entry) => JSON.stringify(entry.frame).includes(text));
}

function toolOutput(call: FakeCallState, callId: string): Record<string, unknown> | undefined {
  const frame = conversationItemFrames(call).find((entry) => {
    const item = frameItem(entry.frame);
    return item?.type === "function_call_output" && item.call_id === callId;
  });
  const item = frame === undefined ? undefined : frameItem(frame.frame);
  if (typeof item?.output !== "string") {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(item.output);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function quotedResultCount(call: FakeCallState): number {
  return conversationItemFrames(call).filter((entry) =>
    JSON.stringify(entry.frame).includes("Confirmed result"),
  ).length;
}

function systemItemFrames(call: FakeCallState) {
  return conversationItemFrames(call).filter((entry) => frameItem(entry.frame)?.role === "system");
}

function quotedResultFrameIndex(call: FakeCallState): number {
  return call.sidebandFrames.findIndex(
    (entry) =>
      entry.type === "conversation.item.create" &&
      JSON.stringify(entry.frame).includes("Confirmed result"),
  );
}

async function waitForOpenCall(e2e: E2eState): Promise<FakeCallState> {
  await expect
    .poll(async () => {
      const call = (await fakeRealtimeState(e2e)).calls.at(-1);
      return Boolean(call?.sidebandOpen && call.dataChannelOpen);
    })
    .toBe(true);
  return latestFakeCall(e2e);
}

async function startCall(voice: Voice, e2e: E2eState): Promise<FakeCallState> {
  await voice.page.getByRole("button", { name: /OpenAI speaks/ }).click();
  await expect(voice.page.locator('[data-thread-call="in-call"]')).toBeVisible({ timeout: 30_000 });
  return waitForOpenCall(e2e);
}

async function openThread(voice: Voice, e2e: E2eState, threadId: string): Promise<void> {
  await voice.page.goto(`/threads/${e2e.environmentId}/${threadId}`);
  await expect(voice.page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });
}

test("places an OpenAI voice call through the fake provider and hangs up cleanly", async ({
  e2e,
  project,
  pairingUrl,
}) => {
  await resetFakeRealtime(e2e);
  const threadId = await seedIdleThread(
    e2e.home,
    e2e.origin,
    project.id,
    "Voice call smoke",
    "showcase",
  );
  const wav = voiceScenarioWav("voice-call-smoke");
  const voice = await openVoicePage({ e2e, pairingUrl, wav });
  try {
    const page = voice.page;
    await page.goto(`/threads/${e2e.environmentId}/${threadId}`);
    await expect(page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: /OpenAI speaks/ }).click();
    await expect(page.locator('[data-thread-call="in-call"]')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-thread-call-voice="openai"]')).toBeVisible();
    // wait for fake sideband and datachannel to be open
    await expect
      .poll(async () => {
        const state = await fakeRealtimeState(e2e);
        const call = state.calls.at(-1);
        return Boolean(call?.sidebandOpen && call.dataChannelOpen);
      })
      .toBe(true);
    await page.getByRole("button", { name: "Hang up" }).click();
    await expect(page.locator('[data-thread-call="ended"]')).toBeVisible();
    await expect(page.locator('[data-thread-call="ended"]')).toContainText("Call ended");
    await expect.poll(async () => (await fakeRealtimeState(e2e)).calls.at(-1)?.hangups).toBe(1);
  } finally {
    await voice.close();
  }
});

test("echo output audio is not taken for user speech", async ({ e2e, project, pairingUrl }) => {
  await resetFakeRealtime(e2e);
  const threadId = await seedIdleThread(e2e.home, e2e.origin, project.id, "Voice call echo");
  const wav = voiceScenarioWav("voice-echo");
  const voice = await openVoicePage({ e2e, pairingUrl, wav });
  try {
    await openThread(voice, e2e, threadId);
    const call = await startCall(voice, e2e);
    await emitFakeBrowser(e2e, call.callId, { type: "response.created" });
    await emitFakeBrowser(e2e, call.callId, { type: "output_audio_buffer.started" });

    await expect
      .poll(async () => {
        const state = await latestFakeCall(e2e);
        return state.remoteTrackReceived && state.rtpReceived > 20 && state.rtpSent > 20;
      })
      .toBe(true);

    const audios = await voice.page.evaluate(() =>
      ((window as unknown as { __voiceAudios?: HTMLAudioElement[] }).__voiceAudios ?? []).map(
        (audio) => {
          const stream = audio.srcObject as MediaStream | null;
          return {
            muted: audio.muted,
            hasStream: Boolean(stream),
            tracks: stream
              ? stream.getTracks().map((track) => ({
                  kind: track.kind,
                  readyState: track.readyState,
                }))
              : [],
          };
        },
      ),
    );
    expect(
      audios.some(
        (audio) =>
          audio.hasStream &&
          audio.muted === false &&
          audio.tracks.some((track) => track.kind === "audio" && track.readyState === "live"),
      ),
    ).toBe(true);

    await expect(voice.page.locator('[data-thread-call="in-call"]')).toBeVisible();
    await expect(voice.page.locator("[data-thread-call-task]")).toHaveCount(0);
    expect((await latestFakeCall(e2e)).browserCommands).toHaveLength(0);

    await emitFakeBrowser(e2e, call.callId, { type: "output_audio_buffer.stopped" });
    await emitFakeBrowser(e2e, call.callId, { type: "response.done" });

    const afterEcho = await latestFakeCall(e2e);
    expect(conversationItemFrames(afterEcho)).toHaveLength(0);
    const conversation = voice.page.getByRole("region", { name: "Conversation" });
    await expect(conversation.locator('[data-message-role="user"]')).toHaveCount(0);

    await fakeToolCall(e2e, call.callId, "tool-echo-seed", "Show the project showcase");
    await expect
      .poll(
        async () => {
          const latest = await latestFakeCall(e2e);
          return (
            toolOutput(latest, "tool-echo-seed")?.status === "sent" &&
            quotedResultCount(latest) >= 1
          );
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    await expect(voice.page.locator('[data-thread-call-task="completed"]')).toBeVisible({
      timeout: 30_000,
    });
    await expect(conversation.getByText("Show the project showcase", { exact: true })).toHaveCount(
      1,
    );
    await expect(conversation.locator('[data-message-role="user"]')).toHaveCount(1);

    await fakeToolCall(e2e, call.callId, "tool-echo-refused", "Delete the repository");
    await expect
      .poll(async () => toolOutput(await latestFakeCall(e2e), "tool-echo-refused"), {
        timeout: 30_000,
      })
      .toBeDefined();
    const refused = toolOutput(await latestFakeCall(e2e), "tool-echo-refused");
    expect(refused?.status).toBe("not_sent");
    expect(String(refused?.reason ?? "")).toContain("hasn't asked");
    await expect(conversation.getByText("Delete the repository")).toHaveCount(0);
    await expect(conversation.locator('[data-message-role="user"]')).toHaveCount(1);
    await expect(voice.page.locator('[data-thread-call-task="completed"]')).toBeVisible();
    await expect(voice.page.locator('[data-thread-call-task="running"]')).toHaveCount(0);

    await emitFakeSideband(e2e, call.callId, { type: "input_audio_buffer.committed" });
    await fakeToolCall(e2e, call.callId, "tool-echo-accepted", "List the project files");
    await expect
      .poll(async () => toolOutput(await latestFakeCall(e2e), "tool-echo-accepted")?.status, {
        timeout: 30_000,
      })
      .toBe("sent");
    await expect(conversation.getByText("List the project files", { exact: true })).toBeVisible();
    await expect(conversation.locator('[data-message-role="user"]')).toHaveCount(2);
    await expect
      .poll(async () => quotedResultCount(await latestFakeCall(e2e)) >= 2, { timeout: 30_000 })
      .toBe(true);
    await expect(voice.page.locator('[data-thread-call-task="completed"]')).toBeVisible({
      timeout: 30_000,
    });

    await voice.page.getByRole("button", { name: "Hang up" }).click();
    await expect(voice.page.locator('[data-thread-call="ended"]')).toBeVisible();
    await expect.poll(async () => (await latestFakeCall(e2e)).hangups).toBe(1);
    expect((await latestFakeCall(e2e)).browserCommands).toHaveLength(0);
  } finally {
    await voice.close();
  }
});

test("barge-in cuts the reply without cancelling the task", async ({
  e2e,
  project,
  pairingUrl,
}) => {
  await resetFakeRealtime(e2e);
  const threadId = await seedIdleThread(e2e.home, e2e.origin, project.id, "Voice call barge-in");
  const wav = voiceScenarioWav("voice-barge-in");
  const voice = await openVoicePage({ e2e, pairingUrl, wav });
  try {
    await openThread(voice, e2e, threadId);
    const call = await startCall(voice, e2e);
    const instruction = "Refactor the parser and run the tests";
    await fakeToolCall(e2e, call.callId, "tool-barge", instruction);
    await expect
      .poll(async () => hasConversationItemText(await latestFakeCall(e2e), "function_call_output"))
      .toBe(true);
    await expect(voice.page.locator('[data-thread-call-task="running"]')).toBeVisible();

    await emitFakeBrowser(e2e, call.callId, { type: "response.created" });
    await emitFakeBrowser(e2e, call.callId, { type: "output_audio_buffer.started" });
    await voice.page.getByRole("button", { name: "Interrupt the reply" }).click();

    await expect
      .poll(async () => {
        const types = (await latestFakeCall(e2e)).browserCommands.map((command) => command.type);
        return types.includes("response.cancel") && types.includes("output_audio_buffer.clear");
      })
      .toBe(true);
    await expect
      .poll(async () =>
        voice.page.evaluate(() => {
          const audios =
            (window as unknown as { __voiceAudios?: HTMLAudioElement[] }).__voiceAudios ?? [];
          return audios.at(-1)?.muted === true;
        }),
      )
      .toBe(true);
    await expect(voice.page.locator('[data-thread-call="in-call"]')).toBeVisible();

    const conversation = voice.page.getByRole("region", { name: "Conversation" });
    await expect(conversation.getByText(/I added/).first()).toBeVisible({ timeout: 30_000 });
    await expect(voice.page.locator('[data-thread-call-task="completed"]')).toBeVisible({
      timeout: 30_000,
    });
    await expect(voice.page.locator('[data-thread-call-task="stopped"]')).toHaveCount(0);
    await expect(conversation.getByText(instruction, { exact: true })).toHaveCount(1);

    await voice.page.getByRole("button", { name: "Hang up" }).click();
    await expect(voice.page.locator('[data-thread-call="ended"]')).toBeVisible();
    await expect.poll(async () => (await latestFakeCall(e2e)).hangups).toBe(1);
  } finally {
    await voice.close();
  }
});

test("long task while speaking announces the result when speech ends", async ({
  e2e,
  project,
  pairingUrl,
}) => {
  await resetFakeRealtime(e2e);
  const threadId = await seedIdleThread(e2e.home, e2e.origin, project.id, "Voice call long task");
  const wav = voiceScenarioWav("voice-long-task");
  const voice = await openVoicePage({ e2e, pairingUrl, wav });
  try {
    await openThread(voice, e2e, threadId);
    const call = await startCall(voice, e2e);
    await fakeToolCall(e2e, call.callId, "tool-long", "Show the project showcase");
    await expect
      .poll(async () => hasConversationItemText(await latestFakeCall(e2e), "function_call_output"))
      .toBe(true);
    await expect(voice.page.locator('[data-thread-call-task="running"]')).toBeVisible();

    await emitFakeSideband(e2e, call.callId, { type: "input_audio_buffer.speech_started" });
    await emitFakeBrowser(e2e, call.callId, { type: "input_audio_buffer.speech_started" });

    await expect
      .poll(async () => quotedResultFrameIndex(await latestFakeCall(e2e)) >= 0, {
        timeout: 30_000,
      })
      .toBe(true);
    await expect(voice.page.locator('[data-thread-call-task="completed"]')).toBeVisible({
      timeout: 30_000,
    });

    const whileSpeaking = await latestFakeCall(e2e);
    const quotedIndex = quotedResultFrameIndex(whileSpeaking);
    expect(quotedIndex).toBeGreaterThanOrEqual(0);
    const afterQuoted = whileSpeaking.sidebandFrames.slice(quotedIndex + 1);
    expect(afterQuoted.some((entry) => entry.type === "response.create")).toBe(false);

    await emitFakeSideband(e2e, call.callId, { type: "input_audio_buffer.speech_stopped" });
    await emitFakeBrowser(e2e, call.callId, { type: "input_audio_buffer.speech_stopped" });
    await expect
      .poll(
        async () => {
          const latest = await latestFakeCall(e2e);
          const index = quotedResultFrameIndex(latest);
          if (index < 0) return false;
          return latest.sidebandFrames
            .slice(index + 1)
            .some((entry) => entry.type === "response.create");
        },
        { timeout: 10_000 },
      )
      .toBe(true);

    await emitFakeBrowser(e2e, call.callId, { type: "response.created" });
    await emitFakeBrowser(e2e, call.callId, { type: "output_audio_buffer.started" });
    await emitFakeBrowser(e2e, call.callId, { type: "output_audio_buffer.stopped" });

    const eventTypes = (await latestFakeCall(e2e)).browserEventsSent.map((event) => event.type);
    const speechStoppedIndex = eventTypes.indexOf("input_audio_buffer.speech_stopped");
    expect(speechStoppedIndex).toBeGreaterThanOrEqual(0);
    expect(eventTypes.slice(speechStoppedIndex + 1)).toContain("output_audio_buffer.started");

    await voice.page.getByRole("button", { name: "Hang up" }).click();
    await expect(voice.page.locator('[data-thread-call="ended"]')).toBeVisible();
    await expect.poll(async () => (await latestFakeCall(e2e)).hangups).toBe(1);
  } finally {
    await voice.close();
  }
});

test("hanging up does not duplicate the instruction", async ({ e2e, project, pairingUrl }) => {
  await resetFakeRealtime(e2e);
  const threadId = await seedIdleThread(e2e.home, e2e.origin, project.id, "Voice call hangup");
  const wav = voiceScenarioWav("voice-hangup");
  const voice = await openVoicePage({ e2e, pairingUrl, wav });
  try {
    await openThread(voice, e2e, threadId);
    const call = await startCall(voice, e2e);
    const instruction = "Add a clamp helper and run the tests";
    await fakeToolCall(e2e, call.callId, "tool-hangup", instruction);
    await expect
      .poll(async () => hasConversationItemText(await latestFakeCall(e2e), "function_call_output"))
      .toBe(true);
    await expect(voice.page.locator('[data-thread-call-task="running"]')).toBeVisible();
    const conversation = voice.page.getByRole("region", { name: "Conversation" });
    await expect(conversation.getByText(instruction, { exact: true })).toHaveCount(1);

    await voice.page.getByRole("button", { name: "Hang up" }).click();
    await expect(voice.page.locator('[data-thread-call="ended"]')).toBeVisible();
    await expect.poll(async () => (await latestFakeCall(e2e)).hangups).toBe(1);

    await expect(conversation.getByText(/I added/).first()).toBeVisible({ timeout: 30_000 });
    await expect(conversation.getByText(instruction, { exact: true })).toHaveCount(1);

    await voice.page.getByRole("button", { name: "Call again" }).click();
    await expect(voice.page.locator('[data-thread-call="in-call"]')).toBeVisible({
      timeout: 30_000,
    });
    const secondCall = await waitForOpenCall(e2e);
    expect(
      secondCall.sidebandFrames.some((entry) => entry.type === "conversation.item.create"),
    ).toBe(false);
    await expect(conversation.getByText(instruction, { exact: true })).toHaveCount(1);

    await voice.page.getByRole("button", { name: "Hang up" }).click();
    await expect(voice.page.locator('[data-thread-call="ended"]')).toBeVisible();
    await expect.poll(async () => (await latestFakeCall(e2e)).hangups).toBe(1);
  } finally {
    await voice.close();
  }
});

test("a voice approval note is not repeated after hangup", async ({ e2e, project, pairingUrl }) => {
  await resetFakeRealtime(e2e);
  const threadId = await seedIdleThread(
    e2e.home,
    e2e.origin,
    project.id,
    "Voice call approval",
    "approval",
    "approval-required",
  );
  const wav = voiceScenarioWav("voice-approval");
  const voice = await openVoicePage({ e2e, pairingUrl, wav });
  try {
    await openThread(voice, e2e, threadId);
    const call = await startCall(voice, e2e);
    const instruction = "Write the summary file";
    await fakeToolCall(e2e, call.callId, "tool-approval", instruction);
    await expect
      .poll(
        async () => {
          const latest = await latestFakeCall(e2e);
          const toolOutput = hasConversationItemText(latest, "function_call_output");
          const approvalNote = systemItemFrames(latest).some((entry) => {
            const item = frameItem(entry.frame);
            return JSON.stringify(item?.content ?? "").includes("approve");
          });
          return toolOutput && approvalNote;
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    await expect(voice.page.locator('[data-thread-call-task="waiting"]')).toBeVisible({
      timeout: 30_000,
    });
    expect(systemItemFrames(await latestFakeCall(e2e))).toHaveLength(1);

    await emitFakeBrowser(e2e, call.callId, { type: "response.created" });
    await emitFakeBrowser(e2e, call.callId, { type: "output_audio_buffer.started" });
    await voice.page.getByRole("button", { name: "Hang up" }).click();
    await expect(voice.page.locator('[data-thread-call="ended"]')).toBeVisible();
    await expect.poll(async () => (await latestFakeCall(e2e)).hangups).toBe(1);

    const conversation = voice.page.getByRole("region", { name: "Conversation" });
    await voice.page.getByRole("button", { name: "Call again" }).click();
    await expect(voice.page.locator('[data-thread-call="in-call"]')).toBeVisible({
      timeout: 30_000,
    });
    const secondCall = await waitForOpenCall(e2e);
    expect(systemItemFrames(secondCall)).toHaveLength(0);
    expect(conversationItemFrames(secondCall)).toHaveLength(0);
    await expect(conversation.getByText(instruction, { exact: true })).toHaveCount(1);

    await voice.page.getByRole("button", { name: "Hang up" }).click();
    await expect(voice.page.locator('[data-thread-call="ended"]')).toBeVisible();
    await expect.poll(async () => (await latestFakeCall(e2e)).hangups).toBe(1);
  } finally {
    await voice.close();
  }
});

test("provider sideband cut ends the call cleanly with the agent's reason", async ({
  e2e,
  project,
  pairingUrl,
}) => {
  await resetFakeRealtime(e2e);
  const threadId = await seedIdleThread(e2e.home, e2e.origin, project.id, "Voice call network");
  const wav = voiceScenarioWav("voice-network");
  const voice = await openVoicePage({ e2e, pairingUrl, wav });
  try {
    await openThread(voice, e2e, threadId);
    const call = await startCall(voice, e2e);
    await emitFakeBrowser(e2e, call.callId, { type: "response.created" });
    await emitFakeBrowser(e2e, call.callId, { type: "output_audio_buffer.started" });
    await closeFakeSideband(e2e, call.callId, { abrupt: true });

    const ended = voice.page.locator('[data-thread-call="ended"]');
    await expect(ended).toBeVisible({ timeout: 30_000 });
    await expect(ended).toContainText("Call ended");
    await expect(ended).toContainText("The agent ended the call.");
    await expect.poll(async () => (await latestFakeCall(e2e)).hangups).toBe(1);

    await ended.getByRole("button", { name: "Dismiss" }).click();
    await expect(voice.page.locator("[data-thread-call]")).toHaveCount(0);
    await voice.page.getByRole("button", { name: /OpenAI speaks/ }).click();
    await expect(voice.page.locator('[data-thread-call="in-call"]')).toBeVisible({
      timeout: 30_000,
    });
    const secondCall = await waitForOpenCall(e2e);
    expect(secondCall.callId).not.toBe(call.callId);

    await voice.page.getByRole("button", { name: "Hang up" }).click();
    await expect(voice.page.locator('[data-thread-call="ended"]')).toBeVisible();
    await expect.poll(async () => (await latestFakeCall(e2e)).hangups).toBe(1);
  } finally {
    await voice.close();
  }
});

test("client network cut ends the call cleanly with a network reason", async ({
  e2e,
  project,
  pairingUrl,
}) => {
  await resetFakeRealtime(e2e);
  const threadId = await seedIdleThread(
    e2e.home,
    e2e.origin,
    project.id,
    "Voice call client network",
  );
  const wav = voiceScenarioWav("voice-client-network");
  const voice = await openVoicePage({ e2e, pairingUrl, wav });
  try {
    const page = voice.page;
    await openThread(voice, e2e, threadId);
    let blockReconnect = false;
    let blockedReconnects = 0;
    let analyzedConnections = 0;
    let current: { page: WebSocketRoute; server: WebSocketRoute } | undefined;
    await page.routeWebSocket(
      (url) => url.pathname === "/ws",
      (ws) => {
        if (blockReconnect) {
          blockedReconnects += 1;
          void ws.close({ code: 1006, reason: "network cut" });
          return;
        }
        const server = ws.connectToServer();
        analyzedConnections += 1;
        current = { page: ws, server };
      },
    );

    await page.reload();
    await expect(page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => analyzedConnections).toBeGreaterThanOrEqual(1);

    await startCall(voice, e2e);
    const active = current;
    if (active === undefined) {
      throw new Error("Expected the routed /ws connection");
    }

    blockReconnect = true;
    current = undefined;
    await active.page.close({ code: 1006, reason: "network cut" });
    try {
      await active.server.close({ code: 1006, reason: "network cut" });
    } catch {
      // The route already forwarded the page close to the server side.
    }

    await expect.poll(async () => (await latestFakeCall(e2e)).hangups, { timeout: 35_000 }).toBe(1);
    expect(blockedReconnects).toBeGreaterThan(0);
    await expect
      .poll(async () => {
        const latest = await latestFakeCall(e2e);
        return latest.sidebandClosed && !latest.sidebandOpen;
      })
      .toBe(true);

    blockReconnect = false;
    await page.evaluate(() => {
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
    });
    const ended = page.locator('[data-thread-call="ended"]');
    await expect(ended).toBeVisible({ timeout: 30_000 });
    await expect(ended).toContainText("Call ended");
    await expect(ended).toContainText(
      /The connection dropped\.|The call ended while you were offline\./,
    );
    await expect(ended).not.toContainText("The agent ended the call.");

    await ended.getByRole("button", { name: "Dismiss" }).click();
    await expect(page.locator("[data-thread-call]")).toHaveCount(0);
  } finally {
    await voice.close();
  }
});

test("denied microphone shows a clear no-access state without hanging a call", async ({
  e2e,
  project,
  pairingUrl,
}) => {
  await resetFakeRealtime(e2e);
  const threadId = await seedIdleThread(e2e.home, e2e.origin, project.id, "Voice call no access");
  const voice = await openVoicePage({ e2e, pairingUrl, allowMicrophone: false });
  try {
    await openThread(voice, e2e, threadId);
    await voice.page.getByRole("button", { name: /OpenAI speaks/ }).click();
    const noAccess = voice.page.locator('[data-thread-call="no-access"]');
    await expect(noAccess).toBeVisible({ timeout: 15_000 });
    await expect(noAccess).toContainText("No access");
    await expect(noAccess).toContainText("Allow the microphone to call.");
    expect((await fakeRealtimeState(e2e)).calls).toHaveLength(0);

    await noAccess.getByRole("button", { name: "Call again" }).click();
    await expect(noAccess).toBeVisible({ timeout: 15_000 });
    await expect(noAccess).toContainText("No access");
    await expect(noAccess).toContainText("Allow the microphone to call.");
    expect((await fakeRealtimeState(e2e)).calls).toHaveLength(0);
    await expect(voice.page.locator('[data-thread-call="connecting"]')).toHaveCount(0);
    await expect(voice.page.locator('[data-thread-call="in-call"]')).toHaveCount(0);
  } finally {
    await voice.close();
  }
});

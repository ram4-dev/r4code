// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { expect, test } from "./fixtures.ts";
import {
  emitFakeBrowser,
  fakeRealtimeState,
  latestFakeCall,
  resetFakeRealtime,
} from "./realtime-control.ts";
import { seedIdleThread } from "./server-api.ts";
import { REPO_ROOT } from "./state.ts";
import { openVoicePage, voiceScenarioWav } from "./voice-media.ts";

interface LatencyMetric {
  readonly n: number;
  readonly p50: number | null;
  readonly p95: number | null;
}

interface LatencyReport {
  readonly endOfSpeechToFirstAudio: LatencyMetric;
  readonly bargeInToSilence: LatencyMetric;
}

test("measures end-of-speech-to-first-audio and barge-in-to-silence p95 with the fake Realtime provider", async ({
  e2e,
  project,
  pairingUrl,
}) => {
  await resetFakeRealtime(e2e);
  const threadId = await seedIdleThread(
    e2e.home,
    e2e.origin,
    project.id,
    "Voice call latency",
    "showcase",
  );
  const wav = voiceScenarioWav("voice-latency");
  const voice = await openVoicePage({ e2e, pairingUrl, wav });
  try {
    const page = voice.page;
    await page.goto(`/threads/${e2e.environmentId}/${threadId}`);
    await expect(page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });

    let latency: LatencyReport | null = null;
    page.on("console", (msg) => {
      if (!msg.text().includes("[thread-call] latency ms")) {
        return;
      }
      const arg = msg.args()[1];
      if (arg) {
        void arg.jsonValue().then((value) => {
          latency = value as LatencyReport;
        });
      }
    });

    await page.getByRole("button", { name: /OpenAI speaks/ }).click();
    await expect(page.locator('[data-thread-call="in-call"]')).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(async () => {
        const call = (await fakeRealtimeState(e2e)).calls.at(-1);
        return Boolean(call?.sidebandOpen && call.dataChannelOpen);
      })
      .toBe(true);
    const call = await latestFakeCall(e2e);

    for (let i = 0; i < 20; i++) {
      await emitFakeBrowser(e2e, call.callId, { type: "input_audio_buffer.speech_stopped" });
      await emitFakeBrowser(e2e, call.callId, { type: "output_audio_buffer.started" });
      await emitFakeBrowser(e2e, call.callId, { type: "output_audio_buffer.stopped" });
    }

    const audioMuted = () =>
      page.evaluate(() => {
        const audios =
          (window as unknown as { __voiceAudios?: HTMLAudioElement[] }).__voiceAudios ?? [];
        return audios.at(-1)?.muted ?? false;
      });
    for (let i = 0; i < 20; i++) {
      await emitFakeBrowser(e2e, call.callId, { type: "output_audio_buffer.started" });
      await expect.poll(audioMuted).toBe(false);
      await page.getByRole("button", { name: "Interrupt the reply" }).click();
      await expect
        .poll(async () => {
          const latest = await latestFakeCall(e2e);
          return (
            latest.browserCommands.filter((command) => command.type === "output_audio_buffer.clear")
              .length >=
            i + 1
          );
        })
        .toBe(true);
      await expect.poll(audioMuted).toBe(true);
    }
    await emitFakeBrowser(e2e, call.callId, { type: "response.created" });
    await expect.poll(audioMuted).toBe(false);

    await page.getByRole("button", { name: "Hang up" }).click();
    await expect(page.locator('[data-thread-call="ended"]')).toBeVisible();
    await expect.poll(async () => (await latestFakeCall(e2e)).hangups).toBe(1);

    await expect.poll(() => latency).not.toBeNull();
    const captured = latency as LatencyReport | null;
    if (captured === null) {
      throw new Error("The client did not log voice call latency");
    }

    for (const metric of [captured.endOfSpeechToFirstAudio, captured.bargeInToSilence]) {
      expect(metric.n).toBeGreaterThanOrEqual(15);
      expect(metric.p50).not.toBeNull();
      expect(metric.p95).not.toBeNull();
      expect(metric.p50 ?? -1).toBeGreaterThanOrEqual(0);
      expect(metric.p95 ?? -1).toBeGreaterThanOrEqual(0);
    }

    const outputDir = NodePath.join(REPO_ROOT, "test-results");
    NodeFS.mkdirSync(outputDir, { recursive: true });
    const artifact = {
      provider: "fake",
      // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- artifact timestamp metadata, not an assertion
      capturedAt: new Date().toISOString(),
      endOfSpeechToFirstAudio: captured.endOfSpeechToFirstAudio,
      bargeInToSilence: captured.bargeInToSilence,
    };
    const text = JSON.stringify(artifact, null, 2);
    NodeFS.writeFileSync(NodePath.join(outputDir, "voice-latency.json"), text);
    test.info().attach("voice-latency", { body: text, contentType: "application/json" });
  } finally {
    await voice.close();
  }
});

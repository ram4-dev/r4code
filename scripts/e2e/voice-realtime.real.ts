// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { expect, test } from "./fixtures.ts";
import { requestRealSpeechWav } from "./real-speech.ts";
import { seedIdleThread } from "./server-api.ts";
import { REPO_ROOT } from "./state.ts";
import { openVoicePage, voiceChannelEvents, type VoiceChannelEvent } from "./voice-media.ts";

interface LatencyMetric {
  readonly n: number;
  readonly p50: number | null;
  readonly p95: number | null;
}

interface LatencyReport {
  readonly endOfSpeechToFirstAudio: LatencyMetric;
  readonly bargeInToSilence: LatencyMetric;
}

function countEvents(
  events: ReadonlyArray<VoiceChannelEvent>,
  types: ReadonlyArray<string>,
): number {
  return events.filter((event) => types.includes(event.type)).length;
}

test("measures real Realtime p95 end-of-speech-to-first-audio and barge-in-to-silence", async ({
  e2e,
  project,
  pairingUrl,
}) => {
  test.setTimeout(300_000);
  const requested = Number(process.env.E2E_REAL_ROUNDS ?? "10");
  const rounds = Number.isInteger(requested) && requested > 0 ? requested : 10;
  expect(e2e.realtimeUrl, "This spec requires real provider mode (E2E_REALTIME_REAL=1)").toBeNull();

  const wav = await requestRealSpeechWav();
  const threadId = await seedIdleThread(e2e.home, e2e.origin, project.id, "Voice real latency");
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
    await expect(page.locator('[data-thread-call="in-call"]')).toBeVisible({ timeout: 60_000 });

    let speechStoppedCount = countEvents(await voiceChannelEvents(page), [
      "input_audio_buffer.speech_stopped",
    ]);
    let outputStartedCount = countEvents(await voiceChannelEvents(page), [
      "output_audio_buffer.started",
    ]);
    let silenceCount = countEvents(await voiceChannelEvents(page), [
      "output_audio_buffer.cleared",
      "output_audio_buffer.stopped",
    ]);

    for (let round = 0; round < rounds; round += 1) {
      speechStoppedCount += 1;
      await expect
        .poll(
          async () =>
            countEvents(await voiceChannelEvents(page), ["input_audio_buffer.speech_stopped"]),
          { timeout: 60_000 },
        )
        .toBeGreaterThanOrEqual(speechStoppedCount);
      speechStoppedCount = countEvents(await voiceChannelEvents(page), [
        "input_audio_buffer.speech_stopped",
      ]);

      outputStartedCount += 1;
      await expect
        .poll(
          async () => countEvents(await voiceChannelEvents(page), ["output_audio_buffer.started"]),
          { timeout: 30_000 },
        )
        .toBeGreaterThanOrEqual(outputStartedCount);
      outputStartedCount = countEvents(await voiceChannelEvents(page), [
        "output_audio_buffer.started",
      ]);

      silenceCount += 1;
      await page.getByRole("button", { name: "Interrupt the reply" }).click();
      await expect
        .poll(
          async () =>
            countEvents(await voiceChannelEvents(page), [
              "output_audio_buffer.cleared",
              "output_audio_buffer.stopped",
            ]),
          { timeout: 10_000 },
        )
        .toBeGreaterThanOrEqual(silenceCount);
      silenceCount = countEvents(await voiceChannelEvents(page), [
        "output_audio_buffer.cleared",
        "output_audio_buffer.stopped",
      ]);
    }

    await page.getByRole("button", { name: "Hang up" }).click();
    await expect(page.locator('[data-thread-call="ended"]')).toBeVisible();
    await expect.poll(() => latency).not.toBeNull();
    const captured = latency as LatencyReport | null;
    if (captured === null) {
      throw new Error("The client did not log voice call latency");
    }

    for (const metric of [captured.endOfSpeechToFirstAudio, captured.bargeInToSilence]) {
      expect(metric.n).toBeGreaterThanOrEqual(rounds);
      expect(metric.p50).not.toBeNull();
      expect(metric.p95).not.toBeNull();
      expect(metric.p50 ?? -1).toBeGreaterThanOrEqual(0);
      expect(metric.p95 ?? -1).toBeGreaterThanOrEqual(0);
    }

    const outputDir = NodePath.join(REPO_ROOT, "test-results");
    NodeFS.mkdirSync(outputDir, { recursive: true });
    const artifact = {
      provider: "openai-realtime",
      model: "gpt-realtime",
      rounds,
      capturedAt: new Date().toISOString(),
      endOfSpeechToFirstAudio: captured.endOfSpeechToFirstAudio,
      bargeInToSilence: captured.bargeInToSilence,
    };
    const text = JSON.stringify(artifact, null, 2);
    NodeFS.writeFileSync(NodePath.join(outputDir, "voice-latency-real.json"), text);
    test.info().attach("voice-latency-real", { body: text, contentType: "application/json" });
  } finally {
    await voice.close();
  }
});

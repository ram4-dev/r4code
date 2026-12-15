// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off
import { chromium, expect, type Browser, type Page } from "@playwright/test";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { E2E_DIR, type E2eState } from "./state.ts";

const SAMPLE_RATE = 48_000;
const DURATION_SECONDS = 8;
const BURST_MS = 250;
const GAP_MS = 200;
const HEADER_BYTES = 44;

function hashName(name: string): number {
  let hash = 2_166_136_261;
  for (let index = 0; index < name.length; index += 1) {
    hash ^= name.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return hash >>> 0;
}

function writeWavHeader(buffer: Buffer, dataBytes: number): void {
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(SAMPLE_RATE * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataBytes, 40);
}

export interface VoiceChannelEvent {
  readonly at: number;
  readonly type: string;
}

export function voiceScenarioWav(name: string): string {
  const fixturesDir = NodePath.join(E2E_DIR, "fixtures");
  const wavPath = NodePath.join(fixturesDir, `${name}.wav`);
  if (NodeFS.existsSync(wavPath)) {
    return wavPath;
  }
  NodeFS.mkdirSync(fixturesDir, { recursive: true });

  const hash = hashName(name);
  const tone1 = 180 + (hash % 270);
  const tone2 = 180 + ((hash >>> 9) % 270);
  const totalSamples = SAMPLE_RATE * DURATION_SECONDS;
  const dataBytes = totalSamples * 2;
  const buffer = Buffer.alloc(HEADER_BYTES + dataBytes);
  writeWavHeader(buffer, dataBytes);

  const burstSamples = Math.round((BURST_MS * SAMPLE_RATE) / 1000);
  const gapSamples = Math.round((GAP_MS * SAMPLE_RATE) / 1000);
  const cycleSamples = burstSamples + gapSamples;
  const twoPi = Math.PI * 2;

  for (let sample = 0; sample < totalSamples; sample += 1) {
    const inCycle = sample % cycleSamples;
    let amplitude = 0;
    if (inCycle < burstSamples) {
      const progress = inCycle / burstSamples;
      const modulator = 0.5 - 0.5 * Math.cos(twoPi * progress);
      amplitude = 0.15 + 0.3 * modulator;
    }
    const seconds = sample / SAMPLE_RATE;
    const carrier =
      0.6 * Math.sin(twoPi * tone1 * seconds) + 0.4 * Math.sin(twoPi * tone2 * seconds);
    const value = Math.max(-1, Math.min(1, amplitude * carrier));
    buffer.writeInt16LE(Math.round(value * 32_767), HEADER_BYTES + sample * 2);
  }

  NodeFS.writeFileSync(wavPath, buffer);
  return wavPath;
}

function isClosedError(error: unknown): boolean {
  return error instanceof Error && /closed/i.test(error.message);
}

export async function openVoicePage(options: {
  readonly e2e: E2eState;
  readonly pairingUrl: string;
  readonly wav?: string | undefined;
  readonly allowMicrophone?: boolean | undefined;
}): Promise<{
  readonly browser: Browser;
  readonly page: Page;
  readonly close: () => Promise<void>;
}> {
  const args = ["--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"];
  if (options.allowMicrophone !== false) {
    args.push("--use-fake-ui-for-media-stream");
  }
  if (options.wav !== undefined) {
    args.push(`--use-file-for-fake-audio-capture=${options.wav}`);
  }

  const browser = await chromium.launch({ headless: true, args });
  const close = async (): Promise<void> => {
    try {
      await browser.close();
    } catch (error) {
      if (!isClosedError(error)) {
        throw error;
      }
    }
  };

  try {
    const context = await browser.newContext({
      baseURL: options.e2e.origin,
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();
    await page.addInitScript(() => {
      const original = window.Audio;
      const audios: HTMLAudioElement[] = [];
      function TrackedAudio(this: HTMLAudioElement, ...args: unknown[]) {
        const audio = new (original as unknown as new (...a: unknown[]) => HTMLAudioElement)(
          ...args,
        );
        audios.push(audio);
        return audio;
      }
      TrackedAudio.prototype = original.prototype;
      Object.assign(window, { Audio: TrackedAudio, __voiceAudios: audios });
    });
    await page.addInitScript(() => {
      const tracked = window as unknown as {
        __voiceChannelEvents?: Array<{ at: number; type: string }>;
      };
      const channelEvents = tracked.__voiceChannelEvents ?? [];
      tracked.__voiceChannelEvents = channelEvents;
      const proto = RTCDataChannel.prototype;
      const original = proto.addEventListener;
      proto.addEventListener = function (
        this: RTCDataChannel,
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        options?: boolean | AddEventListenerOptions,
      ) {
        if (type !== "message" || listener === null) {
          return original.call(this, type, listener as EventListenerOrEventListenerObject, options);
        }
        const wrapped: EventListener = (event) => {
          try {
            const data = (event as MessageEvent).data;
            if (typeof data === "string") {
              const parsed: unknown = JSON.parse(data);
              if (typeof parsed === "object" && parsed !== null && "type" in parsed) {
                const eventType = (parsed as { type?: unknown }).type;
                if (typeof eventType === "string") {
                  channelEvents.push({ at: performance.now(), type: eventType });
                }
              }
            }
          } catch {
            // Ignore non-JSON or non-object messages.
          }
          if (typeof listener === "function") {
            listener.call(this, event);
          } else {
            listener.handleEvent(event);
          }
        };
        return original.call(this, type, wrapped, options);
      };
    });
    if (options.allowMicrophone === false) {
      await page.addInitScript(() => {
        if (navigator.mediaDevices) {
          Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
            configurable: true,
            value: () => Promise.reject(new DOMException("Permission denied", "NotAllowedError")),
          });
        }
      });
    }
    await page.goto(options.pairingUrl);
    await expect(page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });
    await expect(page).not.toHaveURL(/\/pair(?:\?|$)/);
    return { browser, page, close };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function voiceChannelEvents(page: Page): Promise<ReadonlyArray<VoiceChannelEvent>> {
  return await page.evaluate(() => {
    const events = (window as unknown as { __voiceChannelEvents?: VoiceChannelEvent[] })
      .__voiceChannelEvents;
    return events ?? [];
  });
}

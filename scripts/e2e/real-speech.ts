// @effect-diagnostics nodeBuiltinImport:off globalFetch:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { E2E_DIR } from "./state.ts";

const OUTPUT_SAMPLE_RATE = 48_000;
const SILENCE_SECONDS = 5;
const HEADER_BYTES = 44;

function writeWavHeader(buffer: Buffer, dataBytes: number): void {
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(OUTPUT_SAMPLE_RATE, 24);
  buffer.writeUInt32LE(OUTPUT_SAMPLE_RATE * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataBytes, 40);
}

function resamplePcm16Mono(pcm: Buffer): Buffer {
  const inputSamples = Math.floor(pcm.length / 2);
  if (inputSamples === 0) {
    throw new Error("OpenAI speech synthesis returned no audio");
  }
  const outputSamples = inputSamples * 2;
  const silenceSamples = OUTPUT_SAMPLE_RATE * SILENCE_SECONDS;
  const totalSamples = outputSamples + silenceSamples;
  const dataBytes = totalSamples * 2;
  const wav = Buffer.alloc(HEADER_BYTES + dataBytes);
  writeWavHeader(wav, dataBytes);

  for (let index = 0; index < outputSamples; index += 1) {
    const position = index / 2;
    const lower = Math.floor(position);
    const fraction = position - lower;
    const upper = Math.min(lower + 1, inputSamples - 1);
    const sample0 = pcm.readInt16LE(lower * 2);
    const sample1 = pcm.readInt16LE(upper * 2);
    const interpolated = Math.round(sample0 + (sample1 - sample0) * fraction);
    const clamped = Math.max(-32_768, Math.min(32_767, interpolated));
    wav.writeInt16LE(clamped, HEADER_BYTES + index * 2);
  }
  // Remaining bytes are already zeroed: five seconds of silence for the looped fake capture.
  return wav;
}

export async function requestRealSpeechWav(): Promise<string> {
  const apiKey = process.env.OPENAI_REALTIME_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "Real speech synthesis requires the OPENAI_REALTIME_API_KEY secret/environment variable",
    );
  }
  const response = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "gpt-4o-mini-tts",
      voice: "alloy",
      input: "Tell me a fun fact about the ocean.",
      response_format: "pcm",
      instructions: "Speak clearly and naturally.",
    }),
  });
  if (!response.ok) {
    throw new Error(
      `OpenAI speech synthesis failed (status ${response.status}); check the OPENAI_REALTIME_API_KEY secret has audio speech access`,
    );
  }
  const pcm = Buffer.from(await response.arrayBuffer());
  const wav = resamplePcm16Mono(pcm);

  const fixturesDir = NodePath.join(E2E_DIR, "fixtures");
  NodeFS.mkdirSync(fixturesDir, { recursive: true });
  const wavPath = NodePath.join(fixturesDir, "realtime-real-speech.wav");
  NodeFS.writeFileSync(wavPath, wav);
  return wavPath;
}

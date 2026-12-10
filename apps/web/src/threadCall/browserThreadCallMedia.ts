import { type ThreadCallMedia, ThreadCallMediaError } from "@t3tools/client-runtime/thread-call";

import { chooseRecordingMicrophone } from "../speech/browserMicrophones";
import { requestMicrophone } from "../speech/requestMicrophone";

const ICE_GATHERING_LIMIT_MS = 3_000;
/** Without the events channel there is no "next reply" signal, so a silenced reply comes back after this. */
const INTERRUPT_FALLBACK_HOLD_MS = 3_000;

/** WebRTC and the microphone need both APIs and a secure page (https or localhost). */
export function browserSupportsThreadCalls(): boolean {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    typeof RTCPeerConnection !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function"
  );
}

const readEventType = (data: unknown): string | null => {
  if (typeof data !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(data);
    return typeof parsed === "object" && parsed !== null && "type" in parsed
      ? String(parsed.type)
      : null;
  } catch {
    return null;
  }
};

const waitForIceGathering = (peer: RTCPeerConnection) =>
  new Promise<void>((resolve) => {
    if (peer.iceGatheringState === "complete") return resolve();
    const done = () => {
      peer.removeEventListener("icegatheringstatechange", check);
      clearTimeout(timer);
      resolve();
    };
    const check = () => {
      if (peer.iceGatheringState === "complete") done();
    };
    const timer = setTimeout(done, ICE_GATHERING_LIMIT_MS);
    peer.addEventListener("icegatheringstatechange", check);
  });

const percentile = (samples: ReadonlyArray<number>, p: number) => {
  const sorted = [...samples].toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? null;
};

/**
 * The browser half of a call: microphone, the agent's voice and the provider's events channel.
 * Only event types are read from the channel, for interrupting and latency; transcripts and audio
 * are never stored.
 */
export function createBrowserThreadCallMedia(): ThreadCallMedia {
  return {
    open: async (onConnection) => {
      if (!browserSupportsThreadCalls()) throw new ThreadCallMediaError({ kind: "unsupported" });
      let microphone: MediaStream;
      try {
        microphone = await requestMicrophone(await chooseRecordingMicrophone());
      } catch (error) {
        throw new ThreadCallMediaError({
          kind:
            error instanceof DOMException &&
            (error.name === "NotAllowedError" || error.name === "SecurityError")
              ? "microphone-denied"
              : "failed",
        });
      }
      const peer = new RTCPeerConnection();
      const voice = new Audio();
      voice.autoplay = true;
      let holdTimer: ReturnType<typeof setTimeout> | undefined;
      const release = () => {
        clearTimeout(holdTimer);
        voice.muted = false;
      };
      const close = () => {
        clearTimeout(holdTimer);
        peer.close();
        for (const track of microphone.getTracks()) track.stop();
        voice.srcObject = null;
      };
      // One sendrecv transceiver: Codex 0.174 forwards the offer as is, and a second recvonly
      // transceiver makes two audio sections.
      for (const track of microphone.getAudioTracks()) peer.addTrack(track, microphone);
      const events = peer.createDataChannel("oai-events");
      peer.addEventListener("track", (event) => {
        voice.srcObject = event.streams[0] ?? new MediaStream([event.track]);
      });
      peer.addEventListener("connectionstatechange", () => {
        const state = peer.connectionState;
        if (state === "connected" || state === "disconnected" || state === "failed") {
          onConnection(state);
        }
      });

      const endOfSpeechToAudio: Array<number> = [];
      const bargeInToSilence: Array<number> = [];
      let speechStoppedAt: number | null = null;
      let bargeInAt: number | null = null;
      let speaking = false;
      events.addEventListener("message", (message) => {
        const type = readEventType(message.data);
        const now = performance.now();
        switch (type) {
          case "input_audio_buffer.speech_started":
            if (speaking) bargeInAt = now;
            release();
            return;
          case "input_audio_buffer.speech_stopped":
            speechStoppedAt = now;
            return;
          case "response.created":
            release();
            return;
          case "output_audio_buffer.started":
            speaking = true;
            release();
            if (speechStoppedAt !== null) endOfSpeechToAudio.push(now - speechStoppedAt);
            speechStoppedAt = null;
            return;
          case "output_audio_buffer.stopped":
          case "output_audio_buffer.cleared":
            speaking = false;
            if (bargeInAt !== null) bargeInToSilence.push(now - bargeInAt);
            bargeInAt = null;
            return;
        }
      });

      try {
        await peer.setLocalDescription(await peer.createOffer());
        await waitForIceGathering(peer);
      } catch {
        close();
        throw new ThreadCallMediaError({ kind: "failed" });
      }
      const offerSdp = peer.localDescription?.sdp;
      if (!offerSdp) {
        close();
        throw new ThreadCallMediaError({ kind: "failed" });
      }
      return {
        offerSdp,
        accept: (answerSdp) => peer.setRemoteDescription({ type: "answer", sdp: answerSdp }),
        setMuted: (muted) => {
          for (const track of microphone.getAudioTracks()) track.enabled = !muted;
        },
        interrupt: () => {
          voice.muted = true;
          if (speaking) bargeInAt = performance.now();
          if (events.readyState === "open") {
            events.send(JSON.stringify({ type: "response.cancel" }));
            events.send(JSON.stringify({ type: "output_audio_buffer.clear" }));
          } else {
            clearTimeout(holdTimer);
            holdTimer = setTimeout(release, INTERRUPT_FALLBACK_HOLD_MS);
          }
        },
        close: () => {
          if (endOfSpeechToAudio.length > 0 || bargeInToSilence.length > 0) {
            // Timings only, for comparing with the V1 probe; nothing said in the call.
            console.info("[thread-call] latency ms", {
              endOfSpeechToFirstAudio: {
                n: endOfSpeechToAudio.length,
                p50: percentile(endOfSpeechToAudio, 50),
                p95: percentile(endOfSpeechToAudio, 95),
              },
              bargeInToSilence: {
                n: bargeInToSilence.length,
                p50: percentile(bargeInToSilence, 50),
                p95: percentile(bargeInToSilence, 95),
              },
            });
          }
          close();
        },
      };
    },
  };
}

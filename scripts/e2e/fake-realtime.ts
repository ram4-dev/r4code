// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off globalDate:off
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import type * as NodeStream from "node:stream";
import {
  MediaStreamTrack,
  RTCPeerConnection,
  RTCRtpCodecParameters,
  RtpHeader,
  RtpPacket,
  type RTCDataChannel,
} from "werift";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const OPCODE_TEXT = 0x1;
const OPCODE_CLOSE = 0x8;
const OPCODE_PING = 0x9;
const OPCODE_PONG = 0xa;
const ICE_GATHERING_TIMEOUT_MS = 2_000;
const RTP_INTERVAL_MS = 20;

export interface FakeCallEvent {
  readonly at: number;
  readonly type: string;
  readonly event: unknown;
}

export interface FakeSidebandFrame {
  readonly at: number;
  readonly type: string;
  readonly frame: unknown;
}

export interface FakeCallState {
  readonly callId: string;
  readonly session: unknown;
  readonly offerSdp: string;
  readonly answerSdp: string;
  readonly sidebandOpen: boolean;
  readonly sidebandClosed: boolean;
  readonly dataChannelOpen: boolean;
  readonly remoteTrackReceived: boolean;
  readonly rtpReceived: number;
  readonly rtpSent: number;
  readonly browserCommands: ReadonlyArray<FakeCallEvent>;
  readonly sidebandFrames: ReadonlyArray<FakeSidebandFrame>;
  readonly sidebandEventsSent: ReadonlyArray<FakeCallEvent>;
  readonly browserEventsSent: ReadonlyArray<FakeCallEvent>;
  readonly hangups: number;
}

export interface FakeRealtimeProvider {
  readonly url: string;
  close(): Promise<void>;
}

interface InternalCall {
  readonly callId: string;
  readonly session: unknown;
  readonly offerSdp: string;
  answerSdp: string;
  sidebandOpen: boolean;
  sidebandClosed: boolean;
  dataChannelOpen: boolean;
  remoteTrackReceived: boolean;
  rtpReceived: number;
  rtpSent: number;
  readonly browserCommands: FakeCallEvent[];
  readonly sidebandFrames: FakeSidebandFrame[];
  readonly sidebandEventsSent: FakeCallEvent[];
  readonly browserEventsSent: FakeCallEvent[];
  hangups: number;
  readonly peer: RTCPeerConnection;
  sidebandSocket: NodeStream.Duplex | undefined;
  dataChannel: RTCDataChannel | undefined;
  rtpInterval: ReturnType<typeof setInterval> | undefined;
}

interface FakeRealtimeConfig {
  autoRespond: boolean;
  autoClear: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function eventType(event: unknown): string {
  return isRecord(event) && typeof event.type === "string" ? event.type : "";
}

function parseOpusPayloadType(sdp: string): number {
  const match = /a=rtpmap:(\d+)\s+opus\/48000(?:\/\d+)?/i.exec(sdp);
  if (match?.[1] !== undefined) {
    const payloadType = Number.parseInt(match[1], 10);
    if (Number.isInteger(payloadType)) {
      return payloadType;
    }
  }
  return 111;
}

function messageText(event: unknown): string | undefined {
  const raw =
    typeof event === "string" ? event : isRecord(event) && "data" in event ? event.data : event;
  if (typeof raw === "string") {
    return raw;
  }
  if (Buffer.isBuffer(raw)) {
    return raw.toString("utf8");
  }
  if (raw instanceof ArrayBuffer) {
    return Buffer.from(raw).toString("utf8");
  }
  if (ArrayBuffer.isView(raw)) {
    return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString("utf8");
  }
  return undefined;
}

function readBody(req: NodeHttp.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    req.on("end", () => {
      resolve(Buffer.concat(chunks));
    });
    req.on("error", reject);
  });
}

function writeJson(res: NodeHttp.ServerResponse, status: number, body: unknown): void {
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": String(payload.length),
  });
  res.end(payload);
}

function writeWebSocketFrame(socket: NodeStream.Duplex, opcode: number, payload: Buffer): void {
  if (socket.destroyed || socket.writableEnded || !socket.writable) {
    return;
  }
  const length = payload.length;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.alloc(2);
    header[1] = length;
  } else if (length < 65_536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  header[0] = 0x80 | opcode;
  socket.write(Buffer.concat([header, payload]));
}

function closeFramePayload(code: number): Buffer {
  const payload = Buffer.alloc(2);
  payload.writeUInt16BE(code, 0);
  return payload;
}

function rejectUpgrade(socket: NodeStream.Duplex, status: number, reason: string): void {
  const body = JSON.stringify({ error: reason });
  const payload = Buffer.from(body, "utf8");
  const response = [
    `HTTP/1.1 ${status} ${reason}`,
    "Content-Type: application/json",
    `Content-Length: ${payload.length}`,
    "Connection: close",
    "",
    "",
  ].join("\r\n");
  socket.end(Buffer.concat([Buffer.from(response, "utf8"), payload]));
}

async function waitForIceGathering(peer: RTCPeerConnection): Promise<void> {
  if (peer.iceGatheringState === "complete") {
    return;
  }
  await new Promise<void>((resolve) => {
    let settled = false;
    let subscription: { unSubscribe: () => void } | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      subscription?.unSubscribe();
      resolve();
    };
    subscription = peer.iceGatheringStateChange.subscribe((state) => {
      if (state === "complete" || peer.iceGatheringState === "complete") {
        finish();
      }
    });
    timer = setTimeout(finish, ICE_GATHERING_TIMEOUT_MS);
    if (peer.iceGatheringState === "complete") {
      finish();
    }
  });
}

export async function startFakeRealtimeProvider(): Promise<FakeRealtimeProvider> {
  const calls: InternalCall[] = [];
  const callsById = new Map<string, InternalCall>();
  const activeSockets = new Set<NodeStream.Duplex>();
  const config: FakeRealtimeConfig = { autoRespond: true, autoClear: true };
  let counter = 0;
  let closed = false;

  function sendSidebandEvent(call: InternalCall, event: Record<string, unknown>): boolean {
    const socket = call.sidebandSocket;
    if (!call.sidebandOpen || socket === undefined || socket.destroyed || socket.writableEnded) {
      return false;
    }
    writeWebSocketFrame(socket, OPCODE_TEXT, Buffer.from(JSON.stringify(event), "utf8"));
    call.sidebandEventsSent.push({ at: Date.now(), type: eventType(event), event });
    return true;
  }

  function sendBrowserEvent(call: InternalCall, event: Record<string, unknown>): boolean {
    const channel = call.dataChannel;
    if (!call.dataChannelOpen || channel === undefined || channel.readyState !== "open") {
      return false;
    }
    channel.send(JSON.stringify(event));
    call.browserEventsSent.push({ at: Date.now(), type: eventType(event), event });
    return true;
  }

  function closeSidebandSocket(
    call: InternalCall,
    options: { readonly code?: number | undefined; readonly abrupt?: boolean | undefined } = {},
  ): void {
    const socket = call.sidebandSocket;
    call.sidebandOpen = false;
    if (socket === undefined) {
      call.sidebandClosed = true;
      return;
    }
    call.sidebandSocket = undefined;
    call.sidebandClosed = true;
    if (socket.destroyed) {
      return;
    }
    if (options.abrupt === true) {
      socket.destroy();
      return;
    }
    const code = options.code ?? 1000;
    writeWebSocketFrame(socket, OPCODE_CLOSE, closeFramePayload(code));
    socket.end();
  }

  function disposeCall(call: InternalCall, abrupt: boolean): void {
    if (call.rtpInterval !== undefined) {
      clearInterval(call.rtpInterval);
      call.rtpInterval = undefined;
    }
    closeSidebandSocket(call, { code: 1000, abrupt });
    if (call.dataChannel !== undefined) {
      try {
        call.dataChannel.close();
      } catch {
        // The peer may already be gone.
      }
      call.dataChannel = undefined;
    }
    call.dataChannelOpen = false;
    void call.peer.close().catch(() => {});
  }

  function snapshot(call: InternalCall): FakeCallState {
    return {
      callId: call.callId,
      session: call.session,
      offerSdp: call.offerSdp,
      answerSdp: call.answerSdp,
      sidebandOpen: call.sidebandOpen,
      sidebandClosed: call.sidebandClosed,
      dataChannelOpen: call.dataChannelOpen,
      remoteTrackReceived: call.remoteTrackReceived,
      rtpReceived: call.rtpReceived,
      rtpSent: call.rtpSent,
      browserCommands: [...call.browserCommands],
      sidebandFrames: [...call.sidebandFrames],
      sidebandEventsSent: [...call.sidebandEventsSent],
      browserEventsSent: [...call.browserEventsSent],
      hangups: call.hangups,
    };
  }

  async function handleNegotiation(
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
  ): Promise<void> {
    const body = await readBody(req);
    const contentType =
      typeof req.headers["content-type"] === "string" ? req.headers["content-type"] : "";
    const authorization =
      typeof req.headers.authorization === "string" ? req.headers.authorization : "";
    const form = await new Request("http://fake.local/", {
      method: "POST",
      headers: { "content-type": contentType, authorization },
      body: body.toString("utf8"),
    }).formData();
    const sdpEntry = form.get("sdp");
    const offerSdp =
      typeof sdpEntry === "string" ? sdpEntry : sdpEntry === null ? "" : await sdpEntry.text();
    const sessionEntry = form.get("session");
    const sessionText =
      typeof sessionEntry === "string"
        ? sessionEntry
        : sessionEntry === null
          ? ""
          : await sessionEntry.text();
    let session: unknown = null;
    if (sessionText.length > 0) {
      try {
        session = JSON.parse(sessionText);
      } catch {
        session = sessionText;
      }
    }

    const peer = new RTCPeerConnection();
    let call: InternalCall | undefined;
    try {
      call = {
        callId: `rtc_fake_${counter++}`,
        session,
        offerSdp,
        answerSdp: "",
        sidebandOpen: false,
        sidebandClosed: false,
        dataChannelOpen: false,
        remoteTrackReceived: false,
        rtpReceived: 0,
        rtpSent: 0,
        browserCommands: [],
        sidebandFrames: [],
        sidebandEventsSent: [],
        browserEventsSent: [],
        hangups: 0,
        peer,
        sidebandSocket: undefined,
        dataChannel: undefined,
        rtpInterval: undefined,
      };
      const activeCall = call;

      peer.onDataChannel.subscribe((channel) => {
        if (channel.label !== "oai-events") {
          return;
        }
        activeCall.dataChannel = channel;
        channel.onopen = () => {
          activeCall.dataChannelOpen = true;
        };
        channel.onclose = () => {
          activeCall.dataChannelOpen = false;
        };
        channel.onmessage = (event) => {
          const text = messageText(event);
          if (text === undefined) {
            return;
          }
          let parsed: unknown;
          try {
            parsed = JSON.parse(text);
          } catch {
            return;
          }
          const type = eventType(parsed);
          activeCall.browserCommands.push({ at: Date.now(), type, event: parsed });
          if (type === "output_audio_buffer.clear" && config.autoClear) {
            queueMicrotask(() => {
              if (activeCall.dataChannel !== channel) {
                return;
              }
              sendBrowserEvent(activeCall, { type: "output_audio_buffer.cleared" });
            });
          }
        };
      });

      peer.onTrack.subscribe((track) => {
        track.onReceiveRtp.subscribe(() => {
          activeCall.remoteTrackReceived = true;
          activeCall.rtpReceived += 1;
        });
      });

      await peer.setRemoteDescription({ type: "offer", sdp: offerSdp });

      const payloadType = parseOpusPayloadType(offerSdp);
      const audioTransceiver = peer
        .getTransceivers()
        .find((transceiver) => transceiver.kind === "audio");
      let outputTrack: MediaStreamTrack | undefined;
      if (audioTransceiver !== undefined) {
        audioTransceiver.direction = "sendrecv";
        outputTrack = new MediaStreamTrack({ kind: "audio" });
        outputTrack.codec = new RTCRtpCodecParameters({
          mimeType: "audio/opus",
          clockRate: 48000,
          channels: 2,
          payloadType,
        });
        await audioTransceiver.sender.replaceTrack(outputTrack);
      }

      const answer = await peer.createAnswer();
      await peer.setLocalDescription(answer);
      await waitForIceGathering(peer);
      activeCall.answerSdp = peer.localDescription?.sdp ?? answer.sdp;

      callsById.set(activeCall.callId, activeCall);
      calls.push(activeCall);

      if (outputTrack !== undefined) {
        const track = outputTrack;
        const ssrc = NodeCrypto.randomBytes(4).readUInt32BE(0);
        let sequence = NodeCrypto.randomBytes(2).readUInt16BE(0);
        const interval = setInterval(() => {
          const packet = new RtpPacket(
            new RtpHeader({
              version: 2,
              payloadType,
              sequenceNumber: sequence++,
              timestamp: sequence * 960,
              ssrc,
              marker: true,
            }),
            Buffer.from([0xf8, 0xff, 0xfe]),
          );
          track.writeRtp(packet);
          activeCall.rtpSent += 1;
        }, RTP_INTERVAL_MS);
        interval.unref();
        activeCall.rtpInterval = interval;
      }

      res.writeHead(201, {
        "content-type": "application/sdp",
        location: `/v1/realtime/calls/${activeCall.callId}`,
      });
      res.end(activeCall.answerSdp);
    } catch (error) {
      if (call !== undefined) {
        disposeCall(call, true);
        callsById.delete(call.callId);
        const index = calls.indexOf(call);
        if (index !== -1) {
          calls.splice(index, 1);
        }
      } else {
        void peer.close().catch(() => {});
      }
      if (!res.headersSent) {
        writeJson(res, 500, {
          error: error instanceof Error ? error.message : String(error),
        });
      } else {
        res.end();
      }
    }
  }

  function handleUpgrade(
    request: NodeHttp.IncomingMessage,
    socket: NodeStream.Duplex,
    head: Buffer,
  ): void {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/v1/realtime") {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }
    const callId = url.searchParams.get("call_id");
    const call = callId === null ? undefined : callsById.get(callId);
    if (call === undefined) {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }
    const keyHeader = request.headers["sec-websocket-key"];
    const key = typeof keyHeader === "string" ? keyHeader : keyHeader?.[0];
    if (key === undefined || key.length === 0) {
      rejectUpgrade(socket, 400, "Bad Request");
      return;
    }
    const accept = NodeCrypto.createHash("sha1").update(`${key}${WS_GUID}`).digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        "",
      ].join("\r\n"),
    );

    call.sidebandSocket = socket;
    call.sidebandOpen = true;
    call.sidebandClosed = false;

    let buffer: Buffer = Buffer.alloc(0);
    let socketEnded = false;

    const markClosed = () => {
      if (call.sidebandSocket === socket) {
        call.sidebandSocket = undefined;
        call.sidebandOpen = false;
      }
      call.sidebandClosed = true;
    };

    const handleFrame = (opcode: number, payload: Buffer): void => {
      switch (opcode) {
        case OPCODE_TEXT: {
          const text = payload.toString("utf8");
          let parsed: unknown;
          try {
            parsed = JSON.parse(text);
          } catch {
            return;
          }
          const type = eventType(parsed);
          call.sidebandFrames.push({ at: Date.now(), type, frame: parsed });
          if (type === "response.create" && config.autoRespond) {
            queueMicrotask(() => {
              if (!call.sidebandOpen || call.sidebandSocket !== socket) {
                return;
              }
              sendSidebandEvent(call, { type: "response.created" });
              sendSidebandEvent(call, { type: "response.done" });
            });
          }
          return;
        }
        case OPCODE_CLOSE: {
          if (socketEnded) {
            return;
          }
          socketEnded = true;
          const reply = payload.length >= 2 ? Buffer.from(payload.subarray(0, 2)) : Buffer.alloc(0);
          writeWebSocketFrame(socket, OPCODE_CLOSE, reply);
          call.sidebandOpen = false;
          call.sidebandClosed = true;
          if (call.sidebandSocket === socket) {
            call.sidebandSocket = undefined;
          }
          socket.end();
          return;
        }
        case OPCODE_PING:
          writeWebSocketFrame(socket, OPCODE_PONG, payload);
          return;
        case OPCODE_PONG:
          return;
        default:
          return;
      }
    };

    const processBuffer = (): void => {
      while (true) {
        if (buffer.length < 2) {
          return;
        }
        const first = buffer[0] ?? 0;
        const second = buffer[1] ?? 0;
        const opcode = first & 0x0f;
        const masked = (second & 0x80) !== 0;
        let length = second & 0x7f;
        let offset = 2;
        if (length === 126) {
          if (buffer.length < offset + 2) {
            return;
          }
          length = buffer.readUInt16BE(offset);
          offset += 2;
        } else if (length === 127) {
          if (buffer.length < offset + 8) {
            return;
          }
          const bigLength = buffer.readBigUInt64BE(offset);
          if (bigLength > BigInt(Number.MAX_SAFE_INTEGER)) {
            socket.destroy();
            return;
          }
          length = Number(bigLength);
          offset += 8;
        }
        let mask: Buffer | undefined;
        if (masked) {
          if (buffer.length < offset + 4) {
            return;
          }
          mask = buffer.subarray(offset, offset + 4);
          offset += 4;
        }
        if (buffer.length < offset + length) {
          return;
        }
        const payload = Buffer.from(buffer.subarray(offset, offset + length));
        buffer = buffer.subarray(offset + length);
        if (mask !== undefined) {
          for (let index = 0; index < payload.length; index += 1) {
            payload[index] = (payload[index] ?? 0) ^ (mask[index % 4] ?? 0);
          }
        }
        handleFrame(opcode, payload);
      }
    };

    socket.on("data", (chunk: Buffer | string) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      buffer = buffer.length === 0 ? bytes : Buffer.concat([buffer, bytes]);
      processBuffer();
    });
    socket.on("close", () => {
      markClosed();
    });
    socket.on("error", () => {
      markClosed();
      socket.destroy();
    });

    if (head.length > 0) {
      buffer = Buffer.from(head);
      processBuffer();
    }
  }

  async function handleRequest(
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
  ): Promise<void> {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = url.pathname;

    if (method === "POST" && pathname === "/v1/realtime/calls") {
      await handleNegotiation(req, res);
      return;
    }

    if (method === "POST") {
      const hangupMatch = /^\/v1\/realtime\/calls\/([^/]+)\/hangup$/.exec(pathname);
      if (hangupMatch !== null) {
        const callId = decodeURIComponent(hangupMatch[1] ?? "");
        const call = callsById.get(callId);
        if (call === undefined) {
          writeJson(res, 404, { error: "call not found" });
          return;
        }
        call.hangups += 1;
        closeSidebandSocket(call, { code: 1000 });
        if (call.rtpInterval !== undefined) {
          clearInterval(call.rtpInterval);
          call.rtpInterval = undefined;
        }
        if (call.dataChannel !== undefined) {
          try {
            call.dataChannel.close();
          } catch {
            // The peer may already be gone.
          }
          call.dataChannel = undefined;
        }
        call.dataChannelOpen = false;
        void call.peer.close().catch(() => {});
        res.writeHead(200, { "content-length": "0" });
        res.end();
        return;
      }
    }

    if (method === "GET" && pathname === "/__fake/state") {
      writeJson(res, 200, { calls: calls.map(snapshot) });
      return;
    }

    if (method === "POST" && pathname === "/__fake/reset") {
      for (const call of calls) {
        disposeCall(call, true);
      }
      calls.length = 0;
      callsById.clear();
      config.autoRespond = true;
      config.autoClear = true;
      writeJson(res, 200, { ok: true });
      return;
    }

    if (method === "POST" && pathname === "/__fake/config") {
      const raw = await readBody(req);
      const text = raw.toString("utf8").trim();
      if (text.length > 0) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          writeJson(res, 400, { error: "invalid JSON body" });
          return;
        }
        if (isRecord(parsed)) {
          if (typeof parsed.autoRespond === "boolean") {
            config.autoRespond = parsed.autoRespond;
          }
          if (typeof parsed.autoClear === "boolean") {
            config.autoClear = parsed.autoClear;
          }
        }
      }
      writeJson(res, 200, {
        autoRespond: config.autoRespond,
        autoClear: config.autoClear,
      });
      return;
    }

    if (method === "POST") {
      const sidebandCloseMatch = /^\/__fake\/calls\/([^/]+)\/sideband\/close$/.exec(pathname);
      if (sidebandCloseMatch !== null) {
        const callId = decodeURIComponent(sidebandCloseMatch[1] ?? "");
        const call = callsById.get(callId);
        if (call === undefined) {
          writeJson(res, 404, { error: "call not found" });
          return;
        }
        const raw = await readBody(req);
        const text = raw.toString("utf8").trim();
        let options: Record<string, unknown> = {};
        if (text.length > 0) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(text);
          } catch {
            writeJson(res, 400, { error: "invalid JSON body" });
            return;
          }
          if (isRecord(parsed)) {
            options = parsed;
          }
        }
        const code =
          typeof options.code === "number" && Number.isInteger(options.code)
            ? options.code
            : undefined;
        closeSidebandSocket(call, { code, abrupt: options.abrupt === true });
        writeJson(res, 200, { ok: true });
        return;
      }

      const sidebandMatch = /^\/__fake\/calls\/([^/]+)\/sideband$/.exec(pathname);
      if (sidebandMatch !== null) {
        const callId = decodeURIComponent(sidebandMatch[1] ?? "");
        const call = callsById.get(callId);
        if (call === undefined) {
          writeJson(res, 404, { error: "call not found" });
          return;
        }
        const raw = await readBody(req);
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw.toString("utf8"));
        } catch {
          writeJson(res, 400, { error: "invalid JSON body" });
          return;
        }
        if (!isRecord(parsed)) {
          writeJson(res, 400, { error: "body must be a JSON object" });
          return;
        }
        if (!sendSidebandEvent(call, parsed)) {
          writeJson(res, 409, { error: "sideband is not open" });
          return;
        }
        writeJson(res, 200, { ok: true });
        return;
      }

      const browserMatch = /^\/__fake\/calls\/([^/]+)\/browser$/.exec(pathname);
      if (browserMatch !== null) {
        const callId = decodeURIComponent(browserMatch[1] ?? "");
        const call = callsById.get(callId);
        if (call === undefined) {
          writeJson(res, 404, { error: "call not found" });
          return;
        }
        const raw = await readBody(req);
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw.toString("utf8"));
        } catch {
          writeJson(res, 400, { error: "invalid JSON body" });
          return;
        }
        if (!isRecord(parsed)) {
          writeJson(res, 400, { error: "body must be a JSON object" });
          return;
        }
        if (!sendBrowserEvent(call, parsed)) {
          writeJson(res, 409, { error: "data channel is not open" });
          return;
        }
        writeJson(res, 200, { ok: true });
        return;
      }
    }

    writeJson(res, 404, { error: "not found" });
  }

  const server = NodeHttp.createServer((req, res) => {
    void handleRequest(req, res).catch((error: unknown) => {
      if (!res.headersSent) {
        writeJson(res, 500, {
          error: error instanceof Error ? error.message : String(error),
        });
      } else {
        res.end();
      }
    });
  });
  server.on("connection", (socket) => {
    activeSockets.add(socket);
    socket.on("close", () => {
      activeSockets.delete(socket);
    });
  });
  server.on("upgrade", (request, socket, head) => {
    handleUpgrade(request, socket, head);
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(0, "127.0.0.1");
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Fake realtime provider did not bind to a TCP port");
  }
  const url = `http://127.0.0.1:${address.port}`;

  return {
    url,
    close: async () => {
      if (closed) {
        return;
      }
      closed = true;
      for (const call of calls) {
        disposeCall(call, true);
      }
      calls.length = 0;
      callsById.clear();
      for (const socket of activeSockets) {
        socket.destroy();
      }
      activeSockets.clear();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}

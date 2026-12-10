import * as Schema from "effect/Schema";

import { MessageId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * A voice call with the agent of one thread. Media flows between the client and the provider over
 * WebRTC; the server only carries the SDP offer and answer and the call's lifecycle, so audio and
 * transcripts never reach the server's log or the thread's history.
 */
const THREAD_CALL_SDP_MAX_LENGTH = 64 * 1024;

// Not trimmed: a session description must end with CRLF or browsers reject it.
const Sdp = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(THREAD_CALL_SDP_MAX_LENGTH),
);

export const ThreadCallId = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
export type ThreadCallId = typeof ThreadCallId.Type;

export const ThreadCallStartInput = Schema.Struct({
  threadId: ThreadId,
  offerSdp: Sdp,
});
export type ThreadCallStartInput = typeof ThreadCallStartInput.Type;

/**
 * Who speaks on a call. `agent`: the thread's own agent talks and works, billed to its provider
 * account. `openai`: OpenAI Realtime talks, billed to this environment's OpenAI key, and hands
 * the work to the thread's agent as messages sent by the caller.
 */
export const ThreadCallVoice = Schema.Literals(["agent", "openai"]);
export type ThreadCallVoice = typeof ThreadCallVoice.Type;

export const ThreadCallStartResult = Schema.Struct({
  callId: ThreadCallId,
  answerSdp: Sdp,
  /** Absent from servers before voices other than the agent's own. */
  voice: Schema.optionalKey(ThreadCallVoice),
});
export type ThreadCallStartResult = typeof ThreadCallStartResult.Type;

export const ThreadCallRef = Schema.Struct({
  threadId: ThreadId,
  callId: ThreadCallId,
});
export type ThreadCallRef = typeof ThreadCallRef.Type;

/**
 * `hangup`: someone hung up. `provider-closed` / `provider-error`: the provider ended it.
 * `disconnected`: no client followed the call for the reconnect window. `access-revoked`: the
 * member who started it lost the thread. `thread-deleted`: the thread was deleted.
 */
export const ThreadCallEndReason = Schema.Literals([
  "hangup",
  "provider-closed",
  "provider-error",
  "disconnected",
  "access-revoked",
  "thread-deleted",
]);
export type ThreadCallEndReason = typeof ThreadCallEndReason.Type;

/** Work the voice sent to the thread's agent during the call, one message each. */
export const ThreadCallTask = Schema.Struct({
  messageId: MessageId,
  status: Schema.Literals(["running", "waiting", "completed", "failed", "stopped"]),
});
export type ThreadCallTask = typeof ThreadCallTask.Type;

export const ThreadCallEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("live"),
    /** The call's tasks, oldest first; sent again whenever one changes. */
    tasks: Schema.optionalKey(Schema.Array(ThreadCallTask)),
  }),
  Schema.Struct({ type: Schema.Literal("ended"), reason: ThreadCallEndReason }),
]);
export type ThreadCallEvent = typeof ThreadCallEvent.Type;

/**
 * `provider-unsupported`: the thread's agent has no voice calls. `session-stopped`: no agent
 * session is running for the thread. `busy`: the thread already has a call. `provider-denied`:
 * the provider account may not call. `negotiation-failed`: the provider refused or timed out.
 * `not-found`: the call is over or belongs to someone else. `voice-unconfigured`: no OpenAI key.
 */
export const ThreadCallErrorReason = Schema.Literals([
  "provider-unsupported",
  "voice-unconfigured",
  "session-stopped",
  "busy",
  "provider-denied",
  "negotiation-failed",
  "not-found",
]);
export type ThreadCallErrorReason = typeof ThreadCallErrorReason.Type;

export class ThreadCallError extends Schema.TaggedError<ThreadCallError>()("ThreadCallError", {
  threadId: ThreadId,
  reason: ThreadCallErrorReason,
}) {
  override get message(): string {
    return `Thread call failed for ${this.threadId}: ${this.reason}.`;
  }
}

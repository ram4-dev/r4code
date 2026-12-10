import type {
  EnvironmentId,
  ThreadCallEndReason,
  ThreadCallErrorReason,
  ThreadCallEvent,
  ThreadCallTask,
  ThreadCallVoice,
  ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export interface ThreadCallTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

/** `microphone`: the device refused the mic. `thread`: this person may not run the thread. `account`: the provider account has no voice calls. */
export type ThreadCallNoAccess = "microphone" | "thread" | "account";

export type ThreadCallEndCause =
  | ThreadCallEndReason
  | Exclude<ThreadCallErrorReason, "provider-denied">
  | "network"
  | "failed";

export type ThreadCallState =
  | { readonly phase: "idle" }
  | {
      readonly phase: "connecting" | "in-call" | "reconnecting";
      readonly target: ThreadCallTarget;
      readonly muted: boolean;
      /** When the call first went live, so every view shows the same elapsed time. */
      readonly connectedAt: number | null;
      /** Who speaks, known once the server answers. */
      readonly voice: ThreadCallVoice | null;
      /** What the voice sent to the thread's agent during this call. */
      readonly tasks: ReadonlyArray<ThreadCallTask>;
    }
  | {
      readonly phase: "ended";
      readonly target: ThreadCallTarget;
      readonly cause: ThreadCallEndCause;
    }
  | {
      readonly phase: "no-access";
      readonly target: ThreadCallTarget;
      readonly cause: ThreadCallNoAccess;
    };

const IDLE_THREAD_CALL: ThreadCallState = { phase: "idle" };

export class ThreadCallMediaError extends Schema.TaggedError<ThreadCallMediaError>()(
  "ThreadCallMediaError",
  { kind: Schema.Literals(["microphone-denied", "unsupported", "failed"]) },
) {}
const isThreadCallMediaError = Schema.is(ThreadCallMediaError);

export type ThreadCallMediaConnection = "connected" | "disconnected" | "failed";

/** The client's half of a call: its microphone, the agent's voice and the peer connection. */
export interface ThreadCallMediaSession {
  readonly offerSdp: string;
  accept(answerSdp: string): Promise<void>;
  setMuted(muted: boolean): void;
  /** Stops the agent's current reply; a task it started in the thread keeps running. */
  interrupt(): void;
  close(): void;
}

export interface ThreadCallMedia {
  open(onConnection: (state: ThreadCallMediaConnection) => void): Promise<ThreadCallMediaSession>;
}

export type ThreadCallStartOutcome =
  | {
      readonly ok: true;
      readonly callId: string;
      readonly answerSdp: string;
      readonly voice?: ThreadCallVoice | undefined;
    }
  | { readonly ok: false; readonly reason: ThreadCallErrorReason | "no-access" | "failed" };

export interface ThreadCallFollower {
  event(event: ThreadCallEvent): void;
  /** Whether the environment's socket is up; the server keeps the call through a short drop. */
  online(online: boolean): void;
  /** The server no longer knows the call, e.g. it ended while this client was away. */
  lost(): void;
}

export interface ThreadCallTransport {
  start(target: ThreadCallTarget, offerSdp: string): Promise<ThreadCallStartOutcome>;
  hangup(target: ThreadCallTarget, callId: string): Promise<void>;
  follow(target: ThreadCallTarget, callId: string, follower: ThreadCallFollower): () => void;
}

export interface ThreadCallControllerDependencies {
  readonly media: ThreadCallMedia;
  readonly transport: ThreadCallTransport;
  readonly now: () => number;
}

export const isThreadCallActive = (
  state: ThreadCallState,
): state is Extract<ThreadCallState, { readonly muted: boolean }> =>
  state.phase === "connecting" || state.phase === "in-call" || state.phase === "reconnecting";

/**
 * One call at a time for a client. Hanging up, muting and interrupting are separate: interrupting
 * only silences the agent's reply, and nothing here stops or sends work in the thread.
 */
export class ThreadCallController {
  private state: ThreadCallState = IDLE_THREAD_CALL;
  private readonly listeners = new Set<() => void>();
  private operation = 0;
  private session: ThreadCallMediaSession | null = null;
  private callId: string | null = null;
  private unfollow: (() => void) | null = null;
  private mediaConnected = false;
  private serverLive = false;
  private online = true;

  private readonly dependencies: ThreadCallControllerDependencies;

  constructor(dependencies: ThreadCallControllerDependencies) {
    this.dependencies = dependencies;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): ThreadCallState => this.state;

  async start(target: ThreadCallTarget): Promise<void> {
    if (isThreadCallActive(this.state)) return;
    const operation = this.begin();
    this.setState({
      phase: "connecting",
      target,
      muted: false,
      connectedAt: null,
      voice: null,
      tasks: [],
    });
    const { media, transport } = this.dependencies;
    let session: ThreadCallMediaSession;
    try {
      session = await media.open((connection) => this.onMedia(operation, target, connection));
    } catch (error) {
      const kind = isThreadCallMediaError(error) ? error.kind : "failed";
      this.finish(
        operation,
        kind === "microphone-denied"
          ? { phase: "no-access", target, cause: "microphone" }
          : {
              phase: "ended",
              target,
              cause: kind === "unsupported" ? "provider-unsupported" : "failed",
            },
      );
      return;
    }
    if (!this.isCurrent(operation)) {
      session.close();
      return;
    }
    this.session = session;
    const outcome = await transport.start(target, session.offerSdp);
    if (!this.isCurrent(operation)) {
      // Hung up while the provider negotiated: the server only now knows the call.
      if (outcome.ok) void transport.hangup(target, outcome.callId);
      return;
    }
    if (!outcome.ok) {
      this.finish(
        operation,
        outcome.reason === "no-access" || outcome.reason === "provider-denied"
          ? {
              phase: "no-access",
              target,
              cause: outcome.reason === "no-access" ? "thread" : "account",
            }
          : { phase: "ended", target, cause: outcome.reason },
      );
      return;
    }
    this.callId = outcome.callId;
    const negotiating = this.getSnapshot();
    if (isThreadCallActive(negotiating)) {
      this.setState({ ...negotiating, voice: outcome.voice ?? "agent" });
    }
    try {
      await session.accept(outcome.answerSdp);
    } catch {
      if (this.isCurrent(operation)) {
        void transport.hangup(target, outcome.callId);
        this.finish(operation, { phase: "ended", target, cause: "failed" });
      }
      return;
    }
    if (!this.isCurrent(operation)) return;
    this.unfollow = transport.follow(target, outcome.callId, {
      event: (event) => {
        if (!this.isCurrent(operation)) return;
        if (event.type === "ended") {
          this.finish(operation, { phase: "ended", target, cause: event.reason });
          return;
        }
        this.serverLive = true;
        const state = this.state;
        if (isThreadCallActive(state) && event.tasks !== undefined && event.tasks !== state.tasks) {
          this.setState({ ...state, tasks: event.tasks });
        }
        this.refresh();
      },
      online: (online) => {
        if (!this.isCurrent(operation)) return;
        this.online = online;
        this.refresh();
      },
      lost: () => this.finish(operation, { phase: "ended", target, cause: "disconnected" }),
    });
  }

  hangup(): void {
    const state = this.state;
    if (!isThreadCallActive(state)) return;
    const callId = this.callId;
    this.finish(this.operation, { phase: "ended", target: state.target, cause: "hangup" });
    if (callId !== null) void this.dependencies.transport.hangup(state.target, callId);
  }

  setMuted(muted: boolean): void {
    const state = this.state;
    if (!isThreadCallActive(state) || state.muted === muted) return;
    this.session?.setMuted(muted);
    this.setState({ ...state, muted });
  }

  interrupt(): void {
    if (this.state.phase === "in-call") this.session?.interrupt();
  }

  /** Clears an ended or refused call from view. */
  dismiss(): void {
    if (this.state.phase === "ended" || this.state.phase === "no-access") {
      this.setState(IDLE_THREAD_CALL);
    }
  }

  dispose(): void {
    this.hangup();
    this.listeners.clear();
  }

  private onMedia(
    operation: number,
    target: ThreadCallTarget,
    connection: ThreadCallMediaConnection,
  ): void {
    if (!this.isCurrent(operation)) return;
    if (connection === "failed") {
      const callId = this.callId;
      this.finish(operation, { phase: "ended", target, cause: "network" });
      if (callId !== null) void this.dependencies.transport.hangup(target, callId);
      return;
    }
    this.mediaConnected = connection === "connected";
    this.refresh();
  }

  private refresh(): void {
    const state = this.state;
    if (!isThreadCallActive(state)) return;
    const live = this.mediaConnected && this.serverLive && this.online;
    const connectedAt =
      live && state.connectedAt === null ? this.dependencies.now() : state.connectedAt;
    const phase = live ? "in-call" : connectedAt === null ? "connecting" : "reconnecting";
    if (phase !== state.phase || connectedAt !== state.connectedAt) {
      this.setState({ ...state, phase, connectedAt });
    }
  }

  private begin(): number {
    this.mediaConnected = false;
    this.serverLive = false;
    this.online = true;
    return ++this.operation;
  }

  private isCurrent(operation: number): boolean {
    return operation === this.operation && isThreadCallActive(this.state);
  }

  private finish(operation: number, state: ThreadCallState): void {
    if (!this.isCurrent(operation)) return;
    this.operation += 1;
    this.unfollow?.();
    this.unfollow = null;
    this.session?.close();
    this.session = null;
    this.callId = null;
    this.setState(state);
  }

  private setState(state: ThreadCallState): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}

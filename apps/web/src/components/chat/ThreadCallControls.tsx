import { isThreadCallActive, type ThreadCallState } from "@t3tools/client-runtime/thread-call";
import type { EnvironmentId, ThreadCallTask, ThreadCallVoice, ThreadId } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { MicIcon, MicOffIcon, PhoneIcon, PhoneOffIcon, SquareIcon, XIcon } from "lucide-react";

import { browserSupportsThreadCalls } from "../../threadCall/browserThreadCallMedia";
import { threadCallController, useThreadCall } from "../../threadCall/threadCallSession";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

type Settled = Extract<ThreadCallState, { readonly phase: "ended" | "no-access" }>;

function SettledDetail({ state }: { readonly state: Settled }) {
  if (state.phase === "no-access") {
    switch (state.cause) {
      case "microphone":
        return <T>Allow the microphone to call.</T>;
      case "thread":
        return <T>Your role in this project can't start calls.</T>;
      case "account":
        return <T>This account can't make voice calls.</T>;
    }
  }
  switch (state.cause) {
    case "hangup":
      return null;
    case "session-stopped":
      return <T>Send a message first to start the agent.</T>;
    case "provider-unsupported":
      return <T>This agent or browser can't take voice calls.</T>;
    case "busy":
      return <T>This thread already has a call.</T>;
    case "network":
      return <T>The connection dropped.</T>;
    case "disconnected":
      return <T>The call ended while you were offline.</T>;
    case "access-revoked":
      return <T>You lost access to this thread.</T>;
    case "thread-deleted":
      return <T>The thread was deleted.</T>;
    case "voice-unconfigured":
      return <T>Add an OpenAI key in Settings → Voice to call this agent.</T>;
    case "provider-closed":
    case "provider-error":
      return <T>The agent ended the call.</T>;
    case "negotiation-failed":
    case "failed":
    case "not-found":
      return <T>The call couldn't connect.</T>;
  }
}

/** Who speaks, who does the work and who pays for the audio, in one sentence. */
function useCallRoles(voice: ThreadCallVoice, agentName: string) {
  const gt = useGT();
  return voice === "openai"
    ? gt`OpenAI speaks and ${{ agentName }} does the work. Audio is billed to this environment's OpenAI key.`
    : gt`${{ agentName }} speaks and does the work. Audio is billed to its ${{ agentName }} account.`;
}

function TaskStatus({
  task,
  agentName,
}: {
  readonly task: ThreadCallTask;
  readonly agentName: string;
}) {
  switch (task.status) {
    case "running":
      return (
        <T>
          <Var>{agentName}</Var> is working
        </T>
      );
    case "waiting":
      return (
        <T>
          <Var>{agentName}</Var> needs your approval
        </T>
      );
    case "completed":
      return <T>Result confirmed</T>;
    case "failed":
      return <T>The task failed</T>;
    case "stopped":
      return <T>The task stopped</T>;
  }
}

/**
 * Call controls in a thread's header, for agents that take voice calls. Muting and interrupting
 * stay in the call; stopping the agent's work is the composer's Stop, not anything here.
 */
export function ThreadCallControls({
  environmentId,
  threadId,
  voice,
  agentName,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** Who would speak if a call started now; a live call shows who the server chose. */
  readonly voice: ThreadCallVoice;
  readonly agentName: string;
}) {
  const gt = useGT();
  const state = useThreadCall();
  const liveVoice = isThreadCallActive(state) && state.voice !== null ? state.voice : voice;
  const roles = useCallRoles(liveVoice, agentName);
  if (!browserSupportsThreadCalls()) return null;
  const here =
    state.phase !== "idle" &&
    state.target.environmentId === environmentId &&
    state.target.threadId === threadId;
  const start = () => void threadCallController.start({ environmentId, threadId });

  if (!here) {
    const elsewhere = isThreadCallActive(state);
    return (
      <SharedTooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Call the agent`}
            disabled={elsewhere}
            onClick={start}
          />
        }
        label={elsewhere ? gt`A call is already in progress in another thread.` : roles}
      >
        <PhoneIcon aria-hidden />
      </SharedTooltipTrigger>
    );
  }

  if (state.phase === "ended" || state.phase === "no-access") {
    return (
      <div
        role="status"
        data-thread-call={state.phase}
        className="flex shrink-0 items-center gap-1 text-muted-foreground text-xs"
      >
        <PhoneOffIcon aria-hidden className="size-3.5" />
        <span className="font-medium text-foreground">
          {state.phase === "ended" ? <T>Call ended</T> : <T>No access</T>}
        </span>
        <span>
          <SettledDetail state={state} />
        </span>
        <Button size="xs" variant="ghost-muted" onClick={start}>
          <T>Call again</T>
        </Button>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Dismiss`}
          onClick={() => threadCallController.dismiss()}
        >
          <XIcon aria-hidden />
        </Button>
      </div>
    );
  }

  const latestTask = state.tasks.at(-1);
  return (
    <div
      role="status"
      data-thread-call={state.phase}
      className="flex shrink-0 items-center gap-1 text-muted-foreground text-xs"
    >
      <PhoneIcon
        aria-hidden
        className={state.phase === "in-call" ? "size-3.5 text-success" : "size-3.5"}
      />
      <span className="font-medium text-foreground">
        {state.phase === "connecting" ? (
          <T>Connecting…</T>
        ) : state.phase === "in-call" ? (
          <T>In call</T>
        ) : (
          <T>Reconnecting…</T>
        )}
      </span>
      <SharedTooltipTrigger
        render={<span tabIndex={0} aria-label={roles} data-thread-call-voice={liveVoice} />}
        label={roles}
      >
        {liveVoice === "openai" ? (
          <T>
            OpenAI → <Var>{agentName}</Var>
          </T>
        ) : (
          <Var>{agentName}</Var>
        )}
      </SharedTooltipTrigger>
      {latestTask === undefined ? null : (
        <span data-thread-call-task={latestTask.status} aria-live="polite">
          <TaskStatus task={latestTask} agentName={agentName} />
        </span>
      )}
      <SharedTooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={state.muted ? gt`Unmute` : gt`Mute`}
            aria-pressed={state.muted}
            onClick={() => threadCallController.setMuted(!state.muted)}
          />
        }
        label={state.muted ? gt`Unmute` : gt`Mute`}
      >
        {state.muted ? <MicOffIcon aria-hidden /> : <MicIcon aria-hidden />}
      </SharedTooltipTrigger>
      <SharedTooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Interrupt the reply`}
            disabled={state.phase !== "in-call"}
            onClick={() => threadCallController.interrupt()}
          />
        }
        label={gt`Interrupt the reply. The agent's work keeps running.`}
      >
        <SquareIcon aria-hidden />
      </SharedTooltipTrigger>
      <SharedTooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-destructive"
            aria-label={gt`Hang up`}
            onClick={() => threadCallController.hangup()}
          />
        }
        label={gt`Hang up`}
      >
        <PhoneOffIcon aria-hidden />
      </SharedTooltipTrigger>
    </div>
  );
}

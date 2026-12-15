// @effect-diagnostics globalFetch:off
import type { FakeCallState } from "./fake-realtime.ts";
import type { E2eState } from "./state.ts";

export type { FakeCallState } from "./fake-realtime.ts";

async function requestJson(e2e: E2eState, path: string, init?: RequestInit): Promise<unknown> {
  if (e2e.realtimeUrl === null) {
    throw new Error("The fake Realtime provider is not running in real provider mode");
  }
  const response = await fetch(`${e2e.realtimeUrl}${path}`, init);
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(
      `Fake realtime ${init?.method ?? "GET"} ${path} failed (${response.status}): ${text}`,
    );
  }
  const text = await response.text();
  if (text.length === 0) {
    return undefined;
  }
  return JSON.parse(text) as unknown;
}

function postJson(body: Record<string, unknown>): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

export async function fakeRealtimeState(e2e: E2eState): Promise<{ calls: FakeCallState[] }> {
  const result = await requestJson(e2e, "/__fake/state");
  if (typeof result !== "object" || result === null || !("calls" in result)) {
    throw new Error("Fake realtime state response did not include calls");
  }
  return result as { calls: FakeCallState[] };
}

export async function resetFakeRealtime(e2e: E2eState): Promise<void> {
  await requestJson(e2e, "/__fake/reset", { method: "POST" });
}

export async function emitFakeSideband(
  e2e: E2eState,
  callId: string,
  event: Record<string, unknown>,
): Promise<void> {
  await requestJson(e2e, `/__fake/calls/${encodeURIComponent(callId)}/sideband`, postJson(event));
}

export async function emitFakeBrowser(
  e2e: E2eState,
  callId: string,
  event: Record<string, unknown>,
): Promise<void> {
  await requestJson(e2e, `/__fake/calls/${encodeURIComponent(callId)}/browser`, postJson(event));
}

export async function closeFakeSideband(
  e2e: E2eState,
  callId: string,
  options?: { code?: number; abrupt?: boolean },
): Promise<void> {
  await requestJson(
    e2e,
    `/__fake/calls/${encodeURIComponent(callId)}/sideband/close`,
    postJson(options ?? {}),
  );
}

export async function fakeToolCall(
  e2e: E2eState,
  callId: string,
  toolCallId: string,
  instruction: string,
): Promise<void> {
  await emitFakeSideband(e2e, callId, {
    type: "response.function_call_arguments.done",
    call_id: toolCallId,
    name: "send_to_agent",
    arguments: JSON.stringify({ instruction }),
  });
}

export async function latestFakeCall(e2e: E2eState): Promise<FakeCallState> {
  const state = await fakeRealtimeState(e2e);
  const call = state.calls.at(-1);
  if (call === undefined) {
    throw new Error("No fake realtime call recorded");
  }
  return call;
}

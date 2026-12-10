import { EnvironmentAuthorizationError, ThreadCallError, WS_METHODS } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult, type Atom, type AtomRegistry } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import type { ThreadCallTransport } from "../threadCall/controller.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  environmentConnectionAtom,
  runAtomCommand,
} from "./runtime.ts";

const isThreadCallError = Schema.is(ThreadCallError);
const isAuthorizationError = Schema.is(EnvironmentAuthorizationError);

/** A voice call's RPCs. The SDP offer and answer are its only payloads; audio never passes here. */
export function createThreadCallEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    start: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:thread-call:start",
      tag: WS_METHODS.threadCallStart,
    }),
    hangup: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:thread-call:hangup",
      tag: WS_METHODS.threadCallHangup,
    }),
    watch: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:thread-call:watch",
      tag: WS_METHODS.threadCallWatch,
      idleTtlMs: 0,
    }),
  };
}

export type ThreadCallEnvironmentAtoms = ReturnType<typeof createThreadCallEnvironmentAtoms>;

export function createThreadCallTransport<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  registry: AtomRegistry.AtomRegistry,
  atoms: ThreadCallEnvironmentAtoms,
): ThreadCallTransport {
  return {
    start: async (target, offerSdp) => {
      const result = await runAtomCommand(registry, atoms.start, {
        environmentId: target.environmentId,
        input: { threadId: target.threadId, offerSdp },
      });
      if (result._tag === "Success") return { ok: true, ...result.value };
      const failure = Option.getOrUndefined(Cause.findErrorOption(result.cause));
      if (isThreadCallError(failure)) return { ok: false, reason: failure.reason };
      if (isAuthorizationError(failure)) return { ok: false, reason: "no-access" };
      return { ok: false, reason: "failed" };
    },
    hangup: async (target, callId) => {
      await runAtomCommand(registry, atoms.hangup, {
        environmentId: target.environmentId,
        input: { threadId: target.threadId, callId },
      });
    },
    follow: (target, callId, follower) => {
      const stopWatching = registry.subscribe(
        atoms.watch({
          environmentId: target.environmentId,
          input: { threadId: target.threadId, callId },
        }),
        (result) => {
          if (AsyncResult.isSuccess(result)) follower.event(result.value);
          else if (AsyncResult.isFailure(result) && !Cause.hasInterruptsOnly(result.cause)) {
            follower.lost();
          }
        },
        { immediate: true },
      );
      const stopConnection = registry.subscribe(
        environmentConnectionAtom(runtime, target.environmentId),
        (result) => {
          const connection = AsyncResult.getOrElse(result, () => null);
          follower.online(connection !== null && connection[0].phase === "connected");
        },
        { immediate: true },
      );
      return () => {
        stopWatching();
        stopConnection();
      };
    },
  };
}

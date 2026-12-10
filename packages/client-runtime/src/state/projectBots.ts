import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/** A project's bots, their recent runs and events, and the owner's commands on them. */
export function createProjectBotsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    // Each change sends the project's whole snapshot, so a reconnect needs no catching up.
    snapshot: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:project-bots:snapshot",
      tag: WS_METHODS.projectBotsSubscribe,
    }),
    create: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-bots:create",
      tag: WS_METHODS.projectBotsCreate,
    }),
    update: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-bots:update",
      tag: WS_METHODS.projectBotsUpdate,
    }),
    setStatus: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-bots:set-status",
      tag: WS_METHODS.projectBotsSetStatus,
    }),
  };
}

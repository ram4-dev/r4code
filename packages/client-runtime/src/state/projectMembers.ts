import { type EnvironmentId, WS_METHODS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { Atom, AtomRegistry } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

/** The people an environment's owner lets into some of its projects, and their roles. */
export function createProjectMemberEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const list = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:project-members:list",
    tag: WS_METHODS.projectMembersList,
  });
  const refresh = (registry: AtomRegistry.AtomRegistry, environmentId: EnvironmentId) =>
    Effect.sync(() => registry.refresh(list({ environmentId, input: {} })));
  return {
    list,
    upsert: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-members:upsert",
      tag: WS_METHODS.projectMembersUpsert,
      onSuccess: ({ environmentId }, registry) => refresh(registry, environmentId),
    }),
    remove: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-members:remove",
      tag: WS_METHODS.projectMembersRemove,
      onSuccess: ({ environmentId }, registry) => refresh(registry, environmentId),
    }),
    createPairing: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-members:create-pairing",
      tag: WS_METHODS.projectMembersCreatePairing,
    }),
  };
}

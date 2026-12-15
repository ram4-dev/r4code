import {
  type AuthSessionId,
  type NotchAccessibilityAttribution,
  type NotchAccessibilityClientId,
  type NotchAccessibilityDevice,
  type NotchAccessibilityState,
  OrchestratorMcpFailure,
  projectMemberIdFromSubject,
  type RpcClientId,
} from "@t3tools/contracts";
import type * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import * as ProjectMemberGrants from "../auth/ProjectMemberGrants.ts";

export interface NotchAccessibilityReportInput {
  readonly sessionId: AuthSessionId;
  readonly rpcClientId: RpcClientId;
  readonly subject: string;
  readonly clientId: NotchAccessibilityClientId;
  readonly state: NotchAccessibilityState;
  readonly observedAt: DateTime.Utc;
}

export type NotchAccessibilityReadView =
  | { readonly kind: "owner" }
  | { readonly kind: "member"; readonly memberId: string }
  | { readonly kind: "unattributable" };

interface StoredEntry {
  readonly sessionId: AuthSessionId;
  readonly rpcClientId: RpcClientId;
  readonly device: NotchAccessibilityDevice;
}

const capabilityDenied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const entryKey = (sessionId: AuthSessionId, rpcClientId: RpcClientId, clientId: string) =>
  JSON.stringify([sessionId, rpcClientId, clientId]);

const attributionFor = (subject: string): NotchAccessibilityAttribution => {
  const memberId = projectMemberIdFromSubject(subject);
  return memberId === undefined ? { kind: "owner" } : { kind: "member", memberId };
};

export class NotchAccessibilityRegistry extends Context.Service<
  NotchAccessibilityRegistry,
  {
    readonly report: (input: NotchAccessibilityReportInput) => Effect.Effect<void>;
    readonly removeRpcClient: (
      sessionId: AuthSessionId,
      rpcClientId: RpcClientId,
    ) => Effect.Effect<void>;
    readonly read: (
      view: NotchAccessibilityReadView,
    ) => Effect.Effect<ReadonlyArray<NotchAccessibilityDevice>, OrchestratorMcpFailure>;
  }
>()("t3/notch/NotchAccessibilityRegistry") {}

const make = Effect.gen(function* () {
  const entries = yield* Ref.make<ReadonlyMap<string, StoredEntry>>(new Map());
  const grants = yield* ProjectMemberGrants.ProjectMemberGrants;

  const report = Effect.fn("NotchAccessibilityRegistry.report")(function* (
    input: NotchAccessibilityReportInput,
  ) {
    const entry: StoredEntry = {
      sessionId: input.sessionId,
      rpcClientId: input.rpcClientId,
      device: {
        clientId: input.clientId,
        state: input.state,
        observedAt: input.observedAt,
        attribution: attributionFor(input.subject),
      },
    };
    yield* Ref.update(entries, (current) => {
      const next = new Map(current);
      next.set(entryKey(input.sessionId, input.rpcClientId, input.clientId), entry);
      return next;
    });
  });

  const removeRpcClient = Effect.fn("NotchAccessibilityRegistry.removeRpcClient")(function* (
    sessionId: AuthSessionId,
    rpcClientId: RpcClientId,
  ) {
    yield* Ref.update(entries, (current) => {
      const next = new Map(current);
      for (const [key, entry] of next) {
        if (entry.sessionId === sessionId && entry.rpcClientId === rpcClientId) next.delete(key);
      }
      return next;
    });
  });

  const read = Effect.fn("NotchAccessibilityRegistry.read")(function* (
    view: NotchAccessibilityReadView,
  ) {
    if (view.kind === "unattributable") {
      return yield* capabilityDenied("The caller cannot be attributed to an owner or member.");
    }
    if (view.kind === "member") {
      const member = yield* grants.member(view.memberId);
      if (Option.isNone(member)) {
        return yield* capabilityDenied("The caller is not an existing project member.");
      }
    }
    const current = yield* Ref.get(entries);
    const devices = [...current.values()]
      .map((entry) => entry.device)
      .filter((device) =>
        view.kind === "member"
          ? device.attribution.kind === "member" && device.attribution.memberId === view.memberId
          : true,
      )
      .toSorted((left, right) => left.clientId.localeCompare(right.clientId));
    return devices;
  });

  return NotchAccessibilityRegistry.of({ report, removeRpcClient, read });
});

export const layer = Layer.effect(NotchAccessibilityRegistry, make);

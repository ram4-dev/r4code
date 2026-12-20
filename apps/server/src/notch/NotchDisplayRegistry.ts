import {
  type AuthSessionId,
  type NotchAccessibilityAttribution,
  type NotchDisplayClientId,
  type NotchDisplayDevice,
  type NotchDisplayPreference,
  type NotchDisplayRevision,
  OrchestratorMcpFailure,
  projectMemberIdFromSubject,
  type RpcClientId,
} from "@t3tools/contracts";
import type * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ProjectMemberGrants from "../auth/ProjectMemberGrants.ts";

export interface NotchDisplayReportInput {
  readonly sessionId: AuthSessionId;
  readonly rpcClientId: RpcClientId;
  readonly subject: string;
  readonly clientId: NotchDisplayClientId;
  readonly display: NotchDisplayPreference;
  readonly revision?: NotchDisplayRevision | undefined;
  readonly observedAt: DateTime.Utc;
}

export type NotchDisplayReadView =
  | { readonly kind: "owner" }
  | { readonly kind: "member"; readonly memberId: string }
  | { readonly kind: "unattributable" };

export interface NotchDisplayUpdateInternal {
  readonly clientId: NotchDisplayClientId;
  readonly display: NotchDisplayPreference;
  readonly revision: NotchDisplayRevision;
  readonly attribution: NotchAccessibilityAttribution;
}

interface StoredEntry {
  readonly sessionId: AuthSessionId;
  readonly rpcClientId: RpcClientId;
  readonly clientId: NotchDisplayClientId;
  readonly attribution: NotchAccessibilityAttribution;
  readonly reported: NotchDisplayPreference;
  readonly desired: NotchDisplayPreference | null;
  readonly desiredRevision: NotchDisplayRevision | null;
  readonly observedAt: DateTime.Utc;
}

const capabilityDenied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const invalidRequest = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const entryKey = (sessionId: AuthSessionId, rpcClientId: RpcClientId, clientId: string) =>
  JSON.stringify([sessionId, rpcClientId, clientId]);

const attributionFor = (subject: string): NotchAccessibilityAttribution => {
  const memberId = projectMemberIdFromSubject(subject);
  return memberId === undefined ? { kind: "owner" } : { kind: "member", memberId };
};

const attributionKey = (attribution: NotchAccessibilityAttribution) =>
  attribution.kind === "owner" ? "owner" : `member:${attribution.memberId}`;

type CheckedView = Exclude<NotchDisplayReadView, { readonly kind: "unattributable" }>;

const attributionForView = (view: CheckedView): NotchAccessibilityAttribution =>
  view.kind === "owner" ? { kind: "owner" } : { kind: "member", memberId: view.memberId };

const belongsToView = (entry: StoredEntry, view: CheckedView) =>
  entry.attribution.kind === view.kind &&
  (view.kind === "owner" ||
    (entry.attribution.kind === "member" && entry.attribution.memberId === view.memberId));

const toDevice = (entry: StoredEntry): NotchDisplayDevice => ({
  clientId: entry.clientId,
  display: entry.desired ?? entry.reported,
  observedAt: entry.observedAt,
  attribution: entry.attribution,
});

export class NotchDisplayRegistry extends Context.Service<
  NotchDisplayRegistry,
  {
    readonly report: (input: NotchDisplayReportInput) => Effect.Effect<void>;
    readonly removeRpcClient: (
      sessionId: AuthSessionId,
      rpcClientId: RpcClientId,
    ) => Effect.Effect<void>;
    readonly read: (
      view: NotchDisplayReadView,
    ) => Effect.Effect<ReadonlyArray<NotchDisplayDevice>, OrchestratorMcpFailure>;
    readonly set: (
      view: NotchDisplayReadView,
      input: {
        readonly clientId?: NotchDisplayClientId | undefined;
        readonly display: NotchDisplayPreference;
      },
    ) => Effect.Effect<NotchDisplayDevice, OrchestratorMcpFailure>;
    readonly subscribe: (
      clientId: NotchDisplayClientId,
    ) => Stream.Stream<NotchDisplayUpdateInternal>;
  }
>()("t3/notch/NotchDisplayRegistry") {}

const make = Effect.gen(function* () {
  const entries = yield* Ref.make<ReadonlyMap<string, StoredEntry>>(new Map());
  const random = yield* SecureRandom.SecureRandom;
  const bootId = yield* random.uuidV4();
  const nextCounter = yield* Ref.make(0);
  const changes = yield* PubSub.unbounded<NotchDisplayUpdateInternal>();
  const grants = yield* ProjectMemberGrants.ProjectMemberGrants;
  const writeLock = yield* Semaphore.make(1);

  const reportLocked = Effect.fn("NotchDisplayRegistry.reportLocked")(function* (
    input: NotchDisplayReportInput,
  ) {
    const key = entryKey(input.sessionId, input.rpcClientId, input.clientId);
    const attribution = attributionFor(input.subject);
    yield* Ref.update(entries, (current) => {
      const next = new Map(current);
      const existing = next.get(key);
      const acknowledged =
        input.revision !== undefined &&
        existing?.desiredRevision !== undefined &&
        existing.desiredRevision !== null &&
        input.revision === existing.desiredRevision;
      const desired =
        existing?.desired !== undefined &&
        existing.desired !== null &&
        existing.desired !== input.display &&
        !acknowledged
          ? existing.desired
          : null;
      next.set(key, {
        sessionId: input.sessionId,
        rpcClientId: input.rpcClientId,
        clientId: input.clientId,
        attribution,
        reported: input.display,
        desired,
        desiredRevision: desired === null ? null : (existing?.desiredRevision ?? null),
        observedAt: input.observedAt,
      });
      return next;
    });
  });

  const report = Effect.fn("NotchDisplayRegistry.report")(function* (
    input: NotchDisplayReportInput,
  ) {
    yield* Semaphore.withPermit(writeLock, reportLocked(input));
  });

  const removeRpcClientLocked = Effect.fn("NotchDisplayRegistry.removeRpcClientLocked")(function* (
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

  const removeRpcClient = Effect.fn("NotchDisplayRegistry.removeRpcClient")(function* (
    sessionId: AuthSessionId,
    rpcClientId: RpcClientId,
  ) {
    yield* Semaphore.withPermit(writeLock, removeRpcClientLocked(sessionId, rpcClientId));
  });

  const checkView = Effect.fn("NotchDisplayRegistry.checkView")(function* (
    view: NotchDisplayReadView,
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
    return view;
  });

  const read = Effect.fn("NotchDisplayRegistry.read")(function* (view: NotchDisplayReadView) {
    const checked = yield* checkView(view);
    const current = yield* Ref.get(entries);
    return [...current.values()]
      .filter((entry) =>
        checked.kind === "member"
          ? entry.attribution.kind === "member" && entry.attribution.memberId === checked.memberId
          : true,
      )
      .map(toDevice)
      .toSorted((left, right) => left.clientId.localeCompare(right.clientId));
  });

  const setLocked = Effect.fn("NotchDisplayRegistry.setLocked")(function* (
    view: NotchDisplayReadView,
    input: {
      readonly clientId?: NotchDisplayClientId | undefined;
      readonly display: NotchDisplayPreference;
    },
  ) {
    const checked = yield* checkView(view);
    const current = yield* Ref.get(entries);
    const all = [...current.values()];
    const own = all.filter((entry) => belongsToView(entry, checked));
    if (all.length === 0) {
      return yield* invalidRequest("No connected desktop client reports a notch display.");
    }
    let clientId: NotchDisplayClientId;
    let matching: ReadonlyArray<StoredEntry>;
    if (input.clientId !== undefined) {
      clientId = input.clientId;
      const entriesForClient = all.filter((entry) => entry.clientId === clientId);
      matching = entriesForClient.filter((entry) => belongsToView(entry, checked));
      if (matching.length === 0) {
        return yield* entriesForClient.length > 0
          ? capabilityDenied(
              "That desktop client belongs to another user; a caller can change only its own notch display.",
            )
          : invalidRequest(`No connected desktop client reports notch display for ${clientId}.`);
      }
      if (matching.length < entriesForClient.length) {
        return yield* capabilityDenied(
          `The notch display clientId ${clientId} is reported by more than one user.`,
        );
      }
    } else {
      if (own.length === 0) {
        return yield* capabilityDenied(
          "No connected desktop client reports a notch display for this caller.",
        );
      }
      const ownClientIds = [...new Set(own.map((entry) => entry.clientId))];
      if (ownClientIds.length > 1) {
        return yield* invalidRequest(
          `Several desktop clients report notch display for this caller (${ownClientIds.join(", ")}); pass clientId.`,
        );
      }
      clientId = ownClientIds[0]!;
      matching = own;
      if (matching.length < all.filter((entry) => entry.clientId === clientId).length) {
        return yield* capabilityDenied(
          `The notch display clientId ${clientId} is reported by more than one user.`,
        );
      }
    }
    const first = matching[0]!;
    const shouldPublish = matching.some(
      (entry) => entry.desired !== null || entry.reported !== input.display,
    );
    if (shouldPublish) {
      const counter = yield* Ref.updateAndGet(nextCounter, (current) => current + 1);
      const revision: NotchDisplayRevision = `${bootId}:${counter}`;
      yield* Ref.update(entries, (state) => {
        const next = new Map(state);
        for (const [key, entry] of next) {
          if (entry.clientId !== clientId || !belongsToView(entry, checked)) continue;
          if (entry.desired === null && entry.reported === input.display) continue;
          next.set(key, {
            ...entry,
            desired: entry.reported === input.display ? null : input.display,
            desiredRevision: entry.reported === input.display ? null : revision,
          });
        }
        return next;
      });
      yield* PubSub.publish(changes, {
        clientId,
        display: input.display,
        revision,
        attribution: attributionForView(checked),
      });
    }
    return {
      clientId,
      display: input.display,
      observedAt: first.observedAt,
      attribution: first.attribution,
    } satisfies NotchDisplayDevice;
  });

  const set = Effect.fn("NotchDisplayRegistry.set")(function* (
    view: NotchDisplayReadView,
    input: {
      readonly clientId?: NotchDisplayClientId | undefined;
      readonly display: NotchDisplayPreference;
    },
  ) {
    return yield* Semaphore.withPermit(writeLock, setLocked(view, input));
  });

  const subscribe = (clientId: NotchDisplayClientId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const live = Stream.fromSubscription(yield* PubSub.subscribe(changes)).pipe(
          Stream.filter((update) => update.clientId === clientId),
        );
        const current = yield* Ref.get(entries);
        const published = new Set<string>();
        const initial = [...current.values()].flatMap((entry) => {
          if (
            entry.clientId !== clientId ||
            entry.desired === null ||
            entry.desiredRevision === null
          ) {
            return [];
          }
          const key = `${entry.desired}:${entry.desiredRevision}:${attributionKey(entry.attribution)}`;
          if (published.has(key)) return [];
          published.add(key);
          return [
            {
              clientId,
              display: entry.desired,
              revision: entry.desiredRevision,
              attribution: entry.attribution,
            } satisfies NotchDisplayUpdateInternal,
          ];
        });
        return Stream.concat(Stream.fromIterable(initial), live);
      }),
    );

  return NotchDisplayRegistry.of({ report, removeRpcClient, read, set, subscribe });
});

export const layer = Layer.effect(NotchDisplayRegistry, make);

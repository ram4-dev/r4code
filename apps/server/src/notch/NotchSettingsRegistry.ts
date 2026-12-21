import {
  type AuthSessionId,
  type NotchAccessibilityAttribution,
  type NotchDecisionExpiryMinutes,
  type NotchDecisionSettings,
  type NotchDecisionSurface,
  type NotchSettingsClientId,
  type NotchSettingsDevice,
  type NotchSettingsField,
  type NotchSettingsRevision,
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

export interface NotchSettingsPatch {
  readonly enabled?: boolean | undefined;
  readonly surface?: NotchDecisionSurface | undefined;
  readonly silent?: boolean | undefined;
  readonly expiryMinutes?: NotchDecisionExpiryMinutes | undefined;
}

export interface NotchSettingsReportInput {
  readonly sessionId: AuthSessionId;
  readonly rpcClientId: RpcClientId;
  readonly subject: string;
  readonly clientId: NotchSettingsClientId;
  readonly settings: NotchDecisionSettings;
  readonly revision?: NotchSettingsRevision | undefined;
  readonly observedAt: DateTime.Utc;
}

export type NotchSettingsReadView =
  | { readonly kind: "owner" }
  | { readonly kind: "member"; readonly memberId: string }
  | { readonly kind: "unattributable" };

export interface NotchSettingsUpdateInternal {
  readonly clientId: NotchSettingsClientId;
  readonly settings: NotchDecisionSettings;
  readonly revision: NotchSettingsRevision;
  readonly changed: ReadonlyArray<NotchSettingsField>;
  readonly attribution: NotchAccessibilityAttribution;
}

interface StoredEntry {
  readonly sessionId: AuthSessionId;
  readonly rpcClientId: RpcClientId;
  readonly clientId: NotchSettingsClientId;
  readonly attribution: NotchAccessibilityAttribution;
  readonly reported: NotchDecisionSettings;
  readonly desired: NotchDecisionSettings | null;
  readonly desiredRevision: NotchSettingsRevision | null;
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

const sameSettings = (left: NotchDecisionSettings, right: NotchDecisionSettings) =>
  left.enabled === right.enabled &&
  left.surface === right.surface &&
  left.silent === right.silent &&
  left.expiryMinutes === right.expiryMinutes;

const mergeSettings = (
  current: NotchDecisionSettings,
  patch: NotchSettingsPatch,
): NotchDecisionSettings => ({
  enabled: patch.enabled ?? current.enabled,
  surface: patch.surface ?? current.surface,
  silent: patch.silent ?? current.silent,
  expiryMinutes: patch.expiryMinutes ?? current.expiryMinutes,
});

const NOTCH_SETTINGS_FIELDS: ReadonlyArray<NotchSettingsField> = [
  "enabled",
  "surface",
  "silent",
  "expiryMinutes",
];

const changedSettings = (
  previous: NotchDecisionSettings,
  next: NotchDecisionSettings,
): ReadonlyArray<NotchSettingsField> => [
  ...(previous.enabled === next.enabled ? [] : (["enabled"] as const)),
  ...(previous.surface === next.surface ? [] : (["surface"] as const)),
  ...(previous.silent === next.silent ? [] : (["silent"] as const)),
  ...(previous.expiryMinutes === next.expiryMinutes ? [] : (["expiryMinutes"] as const)),
];

const changedAcrossEntries = (
  matching: ReadonlyArray<StoredEntry>,
  next: NotchDecisionSettings,
): ReadonlyArray<NotchSettingsField> => {
  const changed = new Set(
    matching.flatMap((entry) => [
      ...changedSettings(entry.reported, next),
      ...(entry.desired === null ? [] : changedSettings(entry.desired, next)),
    ]),
  );
  return NOTCH_SETTINGS_FIELDS.filter((field) => changed.has(field));
};

const isEmptyPatch = (patch: NotchSettingsPatch) =>
  patch.enabled === undefined &&
  patch.surface === undefined &&
  patch.silent === undefined &&
  patch.expiryMinutes === undefined;

type CheckedView = Exclude<NotchSettingsReadView, { readonly kind: "unattributable" }>;

const attributionForView = (view: CheckedView): NotchAccessibilityAttribution =>
  view.kind === "owner" ? { kind: "owner" } : { kind: "member", memberId: view.memberId };

const belongsToView = (entry: StoredEntry, view: CheckedView) =>
  entry.attribution.kind === view.kind &&
  (view.kind === "owner" ||
    (entry.attribution.kind === "member" && entry.attribution.memberId === view.memberId));

const toDevice = (entry: StoredEntry): NotchSettingsDevice => ({
  clientId: entry.clientId,
  settings: entry.desired ?? entry.reported,
  observedAt: entry.observedAt,
  attribution: entry.attribution,
});

export class NotchSettingsRegistry extends Context.Service<
  NotchSettingsRegistry,
  {
    readonly report: (input: NotchSettingsReportInput) => Effect.Effect<void>;
    readonly removeRpcClient: (
      sessionId: AuthSessionId,
      rpcClientId: RpcClientId,
    ) => Effect.Effect<void>;
    readonly read: (
      view: NotchSettingsReadView,
    ) => Effect.Effect<ReadonlyArray<NotchSettingsDevice>, OrchestratorMcpFailure>;
    readonly set: (
      view: NotchSettingsReadView,
      input: {
        readonly clientId?: NotchSettingsClientId | undefined;
        readonly patch: NotchSettingsPatch;
      },
    ) => Effect.Effect<NotchSettingsDevice, OrchestratorMcpFailure>;
    readonly subscribe: (
      clientId: NotchSettingsClientId,
    ) => Stream.Stream<NotchSettingsUpdateInternal>;
  }
>()("t3/notch/NotchSettingsRegistry") {}

const make = Effect.gen(function* () {
  const entries = yield* Ref.make<ReadonlyMap<string, StoredEntry>>(new Map());
  const random = yield* SecureRandom.SecureRandom;
  const bootId = yield* random.uuidV4();
  const nextCounter = yield* Ref.make(0);
  const changes = yield* PubSub.unbounded<NotchSettingsUpdateInternal>();
  const grants = yield* ProjectMemberGrants.ProjectMemberGrants;
  const writeLock = yield* Semaphore.make(1);

  const reportLocked = Effect.fn("NotchSettingsRegistry.reportLocked")(function* (
    input: NotchSettingsReportInput,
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
        !sameSettings(existing.desired, input.settings) &&
        !acknowledged
          ? existing.desired
          : null;
      next.set(key, {
        sessionId: input.sessionId,
        rpcClientId: input.rpcClientId,
        clientId: input.clientId,
        attribution,
        reported: input.settings,
        desired,
        desiredRevision: desired === null ? null : (existing?.desiredRevision ?? null),
        observedAt: input.observedAt,
      });
      return next;
    });
  });

  const report = Effect.fn("NotchSettingsRegistry.report")(function* (
    input: NotchSettingsReportInput,
  ) {
    yield* Semaphore.withPermit(writeLock, reportLocked(input));
  });

  const removeRpcClientLocked = Effect.fn("NotchSettingsRegistry.removeRpcClientLocked")(function* (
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

  const removeRpcClient = Effect.fn("NotchSettingsRegistry.removeRpcClient")(function* (
    sessionId: AuthSessionId,
    rpcClientId: RpcClientId,
  ) {
    yield* Semaphore.withPermit(writeLock, removeRpcClientLocked(sessionId, rpcClientId));
  });

  const checkView = Effect.fn("NotchSettingsRegistry.checkView")(function* (
    view: NotchSettingsReadView,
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

  const read = Effect.fn("NotchSettingsRegistry.read")(function* (view: NotchSettingsReadView) {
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

  const setLocked = Effect.fn("NotchSettingsRegistry.setLocked")(function* (
    view: NotchSettingsReadView,
    input: {
      readonly clientId?: NotchSettingsClientId | undefined;
      readonly patch: NotchSettingsPatch;
    },
  ) {
    const checked = yield* checkView(view);
    if (isEmptyPatch(input.patch)) {
      return yield* invalidRequest("Pass at least one notch setting to change.");
    }
    const current = yield* Ref.get(entries);
    const all = [...current.values()];
    const own = all.filter((entry) => belongsToView(entry, checked));
    if (all.length === 0) {
      return yield* invalidRequest("No connected desktop client reports notch settings.");
    }
    let clientId: NotchSettingsClientId;
    let matching: ReadonlyArray<StoredEntry>;
    if (input.clientId !== undefined) {
      clientId = input.clientId;
      const entriesForClient = all.filter((entry) => entry.clientId === clientId);
      matching = entriesForClient.filter((entry) => belongsToView(entry, checked));
      if (matching.length === 0) {
        return yield* entriesForClient.length > 0
          ? capabilityDenied(
              "That desktop client belongs to another user; a caller can change only its own notch settings.",
            )
          : invalidRequest(`No connected desktop client reports notch settings for ${clientId}.`);
      }
      if (matching.length < entriesForClient.length) {
        return yield* capabilityDenied(
          `The notch settings clientId ${clientId} is reported by more than one user.`,
        );
      }
    } else {
      if (own.length === 0) {
        return yield* capabilityDenied(
          "No connected desktop client reports notch settings for this caller.",
        );
      }
      const ownClientIds = [...new Set(own.map((entry) => entry.clientId))];
      if (ownClientIds.length > 1) {
        return yield* invalidRequest(
          `Several desktop clients report notch settings for this caller (${ownClientIds.join(", ")}); pass clientId.`,
        );
      }
      clientId = ownClientIds[0]!;
      matching = own;
      if (matching.length < all.filter((entry) => entry.clientId === clientId).length) {
        return yield* capabilityDenied(
          `The notch settings clientId ${clientId} is reported by more than one user.`,
        );
      }
    }
    const first = matching[0]!;
    const base = first.desired ?? first.reported;
    const next = mergeSettings(base, input.patch);
    const changed = changedAcrossEntries(matching, next);
    const shouldPublish = matching.some(
      (entry) => entry.desired !== null || !sameSettings(entry.reported, next),
    );
    if (shouldPublish) {
      const counter = yield* Ref.updateAndGet(nextCounter, (current) => current + 1);
      const revision: NotchSettingsRevision = `${bootId}:${counter}`;
      yield* Ref.update(entries, (state) => {
        const updated = new Map(state);
        for (const [key, entry] of updated) {
          if (entry.clientId !== clientId || !belongsToView(entry, checked)) continue;
          if (entry.desired === null && sameSettings(entry.reported, next)) continue;
          const matches = sameSettings(entry.reported, next);
          updated.set(key, {
            ...entry,
            desired: matches ? null : next,
            desiredRevision: matches ? null : revision,
          });
        }
        return updated;
      });
      yield* PubSub.publish(changes, {
        clientId,
        settings: next,
        revision,
        changed,
        attribution: attributionForView(checked),
      });
    }
    return {
      clientId,
      settings: next,
      observedAt: first.observedAt,
      attribution: first.attribution,
    } satisfies NotchSettingsDevice;
  });

  const set = Effect.fn("NotchSettingsRegistry.set")(function* (
    view: NotchSettingsReadView,
    input: {
      readonly clientId?: NotchSettingsClientId | undefined;
      readonly patch: NotchSettingsPatch;
    },
  ) {
    return yield* Semaphore.withPermit(writeLock, setLocked(view, input));
  });

  const subscribe = (clientId: NotchSettingsClientId) =>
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
          const changed = changedSettings(entry.reported, entry.desired);
          const key = `${JSON.stringify(entry.desired)}:${entry.desiredRevision}:${attributionKey(entry.attribution)}`;
          if (published.has(key)) return [];
          published.add(key);
          return [
            {
              clientId,
              settings: entry.desired,
              revision: entry.desiredRevision,
              changed,
              attribution: entry.attribution,
            } satisfies NotchSettingsUpdateInternal,
          ];
        });
        return Stream.concat(Stream.fromIterable(initial), live);
      }),
    );

  return NotchSettingsRegistry.of({ report, removeRpcClient, read, set, subscribe });
});

export const layer = Layer.effect(NotchSettingsRegistry, make);

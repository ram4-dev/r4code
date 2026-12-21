import { EnvironmentRegistry, EnvironmentSupervisor } from "@t3tools/client-runtime/connection";
import {
  EnvironmentRpcSubscriptionObserver,
  request,
  type EnvironmentRpcSubscriptionObservation,
} from "@t3tools/client-runtime/rpc";
import {
  type BackgroundScope,
  type ClientActivityReportInput,
  type DesktopBridge,
  type EnvironmentId,
  type NotchAccessibilityState,
  type NotchDecisionSettings,
  type NotchDisplayPreference,
  type NotchDisplayRevision,
  type NotchLayout,
  type NotchSettingsRevision,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { randomUUID } from "./utils";

const CLIENT_ID_STORAGE_KEY = "t3.backgroundActivity.clientId";
const REPORT_INTERVAL_MS = 25_000;
// Shorter than the interval, so a report that never settles cannot hold up the next one.
const REPORT_TIMEOUT_MS = 15_000;
const LEASE_TTL_MS = 45_000;
const RECENT_INTERACTION_WINDOW_MS = LEASE_TTL_MS;
const BASELINE_SCOPES: ReadonlyArray<BackgroundScope> = [{ type: "provider-status" }];

const awaitRpcSession = Effect.gen(function* () {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const current = yield* SubscriptionRef.get(supervisor.session);
  if (Option.isSome(current)) return;
  yield* SubscriptionRef.changes(supervisor.session).pipe(
    Stream.filter(Option.isSome),
    Stream.runHead,
  );
});

interface RetainedScope {
  readonly environmentId: EnvironmentId;
  readonly scope: BackgroundScope;
  refCount: number;
}

const retainedScopes = new Map<string, RetainedScope>();
const retainedScopeListeners = new Set<() => void>();
let notchAccessibilityState: NotchAccessibilityState | null = null;
let notchReportable = false;
let notchDisplayPreference: NotchDisplayPreference = "main";
let notchDisplayRevision: NotchDisplayRevision | undefined;
let notchDisplayChanged: (() => void) | null = null;
let notchSettingsState: NotchDecisionSettings | null = null;
let notchSettingsRevision: NotchSettingsRevision | undefined;
let notchSettingsChanged: (() => void) | null = null;

const sameNotchSettings = (left: NotchDecisionSettings, right: NotchDecisionSettings) =>
  left.enabled === right.enabled &&
  left.surface === right.surface &&
  left.silent === right.silent &&
  left.expiryMinutes === right.expiryMinutes;

export function setNotchDisplayPreference(display: NotchDisplayPreference): void {
  if (notchDisplayPreference === display) return;
  notchDisplayPreference = display;
  notchDisplayChanged?.();
}

export function acknowledgeNotchDisplayRevision(revision: NotchDisplayRevision): void {
  if (notchDisplayRevision === revision) return;
  notchDisplayRevision = revision;
  notchDisplayChanged?.();
}

export function setNotchDecisionSettings(settings: NotchDecisionSettings): void {
  if (notchSettingsState !== null && sameNotchSettings(notchSettingsState, settings)) return;
  notchSettingsState = settings;
  notchSettingsChanged?.();
}

export function acknowledgeNotchSettingsRevision(revision: NotchSettingsRevision): void {
  if (notchSettingsRevision === revision) return;
  notchSettingsRevision = revision;
  notchSettingsChanged?.();
}

function startNotchAccessibilityReporting(
  bridge: DesktopBridge | undefined,
  onStateChange: () => void,
): () => void {
  if (
    bridge === undefined ||
    typeof bridge.getNotchLayout !== "function" ||
    bridge.getClientPlatform?.() !== "darwin"
  ) {
    return () => {};
  }
  let live = true;
  notchReportable = true;
  notchAccessibilityState = "unknown";
  const setState = (next: NotchAccessibilityState) => {
    if (!live || notchAccessibilityState === next) return;
    notchAccessibilityState = next;
    onStateChange();
  };
  const apply = (layout: NotchLayout | null) => setState(layout?.accessibility ?? "unknown");
  const refresh = () => {
    void bridge
      .getNotchLayout()
      .then(apply)
      .catch(() => setState("unknown"));
  };
  refresh();
  const stop = bridge.onNotchAccessibilityChange?.((layout) => {
    if (layout === null) refresh();
    else apply(layout);
  });
  window.addEventListener("focus", refresh);
  return () => {
    live = false;
    notchAccessibilityState = null;
    notchReportable = false;
    notchDisplayRevision = undefined;
    notchSettingsRevision = undefined;
    stop?.();
    window.removeEventListener("focus", refresh);
  };
}

function notifyRetainedScopesChanged(): void {
  for (const listener of retainedScopeListeners) {
    try {
      listener();
    } catch {}
  }
}

function stableScopeKey(environmentId: EnvironmentId, scope: BackgroundScope): string {
  switch (scope.type) {
    case "server-config":
    case "diagnostics":
      return JSON.stringify([environmentId, scope.type]);
    case "provider-status":
      return JSON.stringify([environmentId, scope.type, scope.instanceId ?? null]);
    case "vcs-status":
    case "git-refs":
      return JSON.stringify([environmentId, scope.type, scope.cwd]);
    case "thread":
      return JSON.stringify([environmentId, scope.type, scope.threadId]);
  }
}

export function getClientId(): string {
  try {
    const existing = window.localStorage.getItem(CLIENT_ID_STORAGE_KEY);
    if (existing) return existing;
    const next = randomUUID();
    window.localStorage.setItem(CLIENT_ID_STORAGE_KEY, next);
    return next;
  } catch {
    return "ephemeral-browser-client";
  }
}

function resolveClientKind(): ClientActivityReportInput["clientKind"] {
  return window.desktopBridge ? "desktop-renderer" : "web";
}

function wasRecentlyInteracted(lastInteractionAtMs: number, observedAtMs: number): boolean {
  return (
    lastInteractionAtMs <= observedAtMs &&
    observedAtMs - lastInteractionAtMs <= RECENT_INTERACTION_WINDOW_MS
  );
}

function createActivityReport(
  environmentId: EnvironmentId,
  primaryEnvironmentId: EnvironmentId | undefined,
  lastInteractionAtMs: number,
  observedAtMs: number,
): ClientActivityReportInput {
  const scopes = [...BASELINE_SCOPES];
  for (const entry of retainedScopes.values()) {
    if (entry.environmentId === environmentId) {
      scopes.push(entry.scope);
    }
  }
  return {
    environmentId,
    clientId: getClientId(),
    clientKind: resolveClientKind(),
    visible: document.visibilityState === "visible",
    focused: document.hasFocus(),
    recentlyInteracted: wasRecentlyInteracted(lastInteractionAtMs, observedAtMs),
    appState: document.visibilityState === "visible" ? "active" : "background",
    scopes,
    ttlMs: LEASE_TTL_MS,
    observedAt: DateTime.makeUnsafe(observedAtMs),
    ...(notchAccessibilityState === null
      ? {}
      : { notchAccessibility: { state: notchAccessibilityState } }),
    ...(notchReportable && environmentId === primaryEnvironmentId
      ? {
          notchDisplay: notchDisplayPreference,
          ...(notchDisplayRevision === undefined ? {} : { notchDisplayRevision }),
          ...(notchSettingsState === null
            ? {}
            : {
                notchSettings: notchSettingsState,
                ...(notchSettingsRevision === undefined ? {} : { notchSettingsRevision }),
              }),
        }
      : {}),
  };
}

function scopeForSubscription(
  observation: EnvironmentRpcSubscriptionObservation,
): BackgroundScope | null {
  if (observation.method === WS_METHODS.subscribeResourceTelemetry) {
    return { type: "diagnostics" };
  }
  if (observation.method !== WS_METHODS.subscribeVcsStatus) {
    return null;
  }
  const input = observation.input as { readonly cwd?: unknown; readonly includeRemote?: unknown };
  if (input.includeRemote === false) return null;
  return typeof input.cwd === "string" ? { type: "vcs-status", cwd: input.cwd } : null;
}

function retainBackgroundScope(environmentId: EnvironmentId, scope: BackgroundScope): () => void {
  const key = stableScopeKey(environmentId, scope);
  const existing = retainedScopes.get(key);
  if (existing) {
    existing.refCount += 1;
  } else {
    retainedScopes.set(key, { environmentId, scope, refCount: 1 });
    notifyRetainedScopesChanged();
  }

  return () => {
    const current = retainedScopes.get(key);
    if (!current) return;
    current.refCount -= 1;
    if (current.refCount <= 0) {
      retainedScopes.delete(key);
      notifyRetainedScopesChanged();
    }
  };
}

export function observeBackgroundActivitySubscription(
  observation: EnvironmentRpcSubscriptionObservation,
): Effect.Effect<Effect.Effect<void>> {
  const scope = scopeForSubscription(observation);
  if (scope === null) {
    return Effect.succeed(Effect.void);
  }
  return Effect.sync(() => {
    const release = retainBackgroundScope(observation.environmentId as EnvironmentId, scope);
    return Effect.sync(release);
  });
}

export function retainedBackgroundScopes(
  environmentId: EnvironmentId,
): ReadonlyArray<BackgroundScope> {
  return Array.from(retainedScopes.values(), (entry) =>
    entry.environmentId === environmentId ? entry.scope : null,
  ).filter((scope): scope is BackgroundScope => scope !== null);
}

export const layerObserver = Layer.succeed(
  EnvironmentRpcSubscriptionObserver,
  EnvironmentRpcSubscriptionObserver.of({
    observe: observeBackgroundActivitySubscription,
  }),
);

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    if (typeof window === "undefined" || typeof document === "undefined") {
      return;
    }

    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const clock = yield* Clock.Clock;
    const reporters = new Map<
      EnvironmentId,
      { readonly queue: Queue.Queue<void>; readonly fiber: Fiber.Fiber<void> }
    >();
    const requestReport = () => {
      for (const reporter of reporters.values()) {
        Queue.offerUnsafe(reporter.queue, undefined);
      }
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        notchDisplayChanged = requestReport;
        notchSettingsChanged = requestReport;
        return startNotchAccessibilityReporting(window.desktopBridge, requestReport);
      }),
      (stop) =>
        Effect.sync(() => {
          if (notchDisplayChanged === requestReport) notchDisplayChanged = null;
          if (notchSettingsChanged === requestReport) notchSettingsChanged = null;
          stop();
        }),
    );
    let lastInteractionAtMs = clock.currentTimeMillisUnsafe();
    const recordInteraction = () => {
      const observedAtMs = clock.currentTimeMillisUnsafe();
      const wasRecent = wasRecentlyInteracted(lastInteractionAtMs, observedAtMs);
      lastInteractionAtMs = observedAtMs;
      if (!wasRecent) {
        requestReport();
      }
    };
    const passiveListenerOptions = { passive: true } as const;

    const reportFor = (environmentId: EnvironmentId) =>
      registry
        .run(
          environmentId,
          Effect.gen(function* () {
            yield* awaitRpcSession;
            const entries = yield* SubscriptionRef.get(registry.entries);
            const primaryEnvironmentId = [...entries].find(
              ([, entry]) => entry.target._tag === "PrimaryConnectionTarget",
            )?.[0];
            const observedAtMs = yield* Clock.currentTimeMillis;
            return yield* request(
              WS_METHODS.serverReportClientActivity,
              createActivityReport(
                environmentId,
                primaryEnvironmentId,
                lastInteractionAtMs,
                observedAtMs,
              ),
            );
          }),
        )
        // Not `ignore`: tearing down an environment mid-request interrupts its report,
        // and an interrupt leaking out here would end its reporting loop for good.
        // The timeout covers a live connection that never answers, which would stall it.
        .pipe(
          Effect.timeout(`${REPORT_TIMEOUT_MS} millis`),
          Effect.ignoreCause,
          Effect.withSpan("web.backgroundActivity.report"),
        );

    // One reporting fiber per environment, so an offline remote waiting for its
    // session cannot hold up reports to the primary environment.
    const syncReporters = Effect.gen(function* () {
      const entries = yield* SubscriptionRef.get(registry.entries);
      for (const environmentId of entries.keys()) {
        if (reporters.has(environmentId)) continue;
        const queue = yield* Queue.sliding<void>(1);
        const fiber = yield* Stream.fromQueue(queue).pipe(
          Stream.debounce("250 millis"),
          Stream.runForEach(() => reportFor(environmentId)),
          Effect.forkScoped,
        );
        reporters.set(environmentId, { queue, fiber });
        Queue.offerUnsafe(queue, undefined);
      }
      for (const [environmentId, reporter] of reporters) {
        if (entries.has(environmentId)) continue;
        reporters.delete(environmentId);
        yield* Fiber.interrupt(reporter.fiber);
      }
    });

    yield* syncReporters;

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        retainedScopeListeners.add(requestReport);
        document.addEventListener("visibilitychange", requestReport);
        window.addEventListener("focus", requestReport);
        window.addEventListener("blur", requestReport);
        window.addEventListener("online", requestReport);
        window.addEventListener("pointermove", recordInteraction);
        window.addEventListener("keydown", recordInteraction);
        window.addEventListener("wheel", recordInteraction, passiveListenerOptions);
        window.addEventListener("touchstart", recordInteraction, passiveListenerOptions);
      }),
      () =>
        Effect.sync(() => {
          retainedScopeListeners.delete(requestReport);
          document.removeEventListener("visibilitychange", requestReport);
          window.removeEventListener("focus", requestReport);
          window.removeEventListener("blur", requestReport);
          window.removeEventListener("online", requestReport);
          window.removeEventListener("pointermove", recordInteraction);
          window.removeEventListener("keydown", recordInteraction);
          window.removeEventListener("wheel", recordInteraction);
          window.removeEventListener("touchstart", recordInteraction);
        }),
    );

    yield* SubscriptionRef.changes(registry.entries).pipe(
      Stream.runForEach(() => syncReporters.pipe(Effect.tap(() => Effect.sync(requestReport)))),
      Effect.forkScoped,
    );
    yield* Effect.sync(requestReport).pipe(
      Effect.repeat(Schedule.spaced(`${REPORT_INTERVAL_MS} millis`)),
      Effect.forkScoped,
    );
  }),
);

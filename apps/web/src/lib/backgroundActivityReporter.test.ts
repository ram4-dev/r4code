import { EnvironmentRegistry, EnvironmentSupervisor } from "@t3tools/client-runtime/connection";
import { DEFAULT_NOTCH_DECISION_SETTINGS, EnvironmentId, WS_METHODS } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import {
  layer,
  observeBackgroundActivitySubscription,
  retainedBackgroundScopes,
  setNotchDecisionSettings,
} from "./backgroundActivityReporter.ts";

describe("wasRecentlyInteracted", () => {
  it.effect("retains an observed subscription until its returned finalizer runs", () =>
    Effect.gen(function* () {
      const environmentId = EnvironmentId.make("environment-observation-test");
      const scope = { type: "vcs-status" as const, cwd: "/repo" };
      const releasePassive = yield* observeBackgroundActivitySubscription({
        environmentId,
        method: WS_METHODS.subscribeVcsStatus,
        input: { cwd: scope.cwd, includeRemote: false },
      });
      expect(retainedBackgroundScopes(environmentId)).toEqual([]);
      const release = yield* observeBackgroundActivitySubscription({
        environmentId,
        method: WS_METHODS.subscribeVcsStatus,
        input: { cwd: scope.cwd },
      });

      expect(retainedBackgroundScopes(environmentId)).toEqual([scope]);

      yield* releasePassive;
      expect(retainedBackgroundScopes(environmentId)).toEqual([scope]);

      yield* release;
      expect(retainedBackgroundScopes(environmentId)).toEqual([]);
    }),
  );
});

describe("layer", () => {
  beforeEach(() => {
    const target = new EventTarget();
    const listeners = {
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      dispatchEvent: target.dispatchEvent.bind(target),
    };
    vi.stubGlobal("window", {
      ...listeners,
      localStorage: { getItem: () => "client", setItem: () => undefined },
    });
    vi.stubGlobal("document", { ...listeners, visibilityState: "visible", hasFocus: () => true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // As when an environment's connection is torn down while its report is in flight.
  it.effect("keeps reporting after a report is interrupted", () =>
    Effect.gen(function* () {
      const entries = yield* SubscriptionRef.make(
        new Map([
          [
            EnvironmentId.make("environment-reporter-test"),
            { target: { _tag: "PrimaryConnectionTarget" as const } },
          ],
        ]),
      );
      let calls = 0;
      const registry = EnvironmentRegistry.EnvironmentRegistry.of({
        entries,
        run: () => {
          calls += 1;
          return calls === 1 ? Effect.failCause(Cause.interrupt()) : Effect.void;
        },
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);

      yield* Layer.build(
        layer.pipe(Layer.provide(Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry))),
      );
      yield* TestClock.adjust("1 second");
      expect(calls).toBe(1);

      yield* TestClock.adjust("25 seconds");
      expect(calls).toBe(2);
    }),
  );

  it.effect("waits for the environment's RPC session before sending a report", () =>
    Effect.gen(function* () {
      const environmentId = EnvironmentId.make("environment-session-wait-test");
      const entries = yield* SubscriptionRef.make(
        new Map([[environmentId, { target: { _tag: "PrimaryConnectionTarget" as const } }]]),
      );
      const session = yield* SubscriptionRef.make<Option.Option<unknown>>(Option.none());
      const reports: Array<unknown> = [];
      const registry = EnvironmentRegistry.EnvironmentRegistry.of({
        entries,
        run: <A, E, R>(_environmentId: EnvironmentId, effect: Effect.Effect<A, E, R>) =>
          Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, {
            target: { environmentId, label: "test" },
            session,
          } as unknown as EnvironmentSupervisor.EnvironmentSupervisor["Service"]),
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);

      yield* Layer.build(
        layer.pipe(Layer.provide(Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry))),
      );
      yield* TestClock.adjust("1 second");
      expect(reports).toEqual([]);

      yield* SubscriptionRef.set(
        session,
        Option.some({
          client: {
            [WS_METHODS.serverReportClientActivity]: (input: unknown) =>
              Effect.sync(() => {
                reports.push(input);
              }),
          },
        }),
      );
      yield* TestClock.adjust("1 millis");
      expect(reports).toHaveLength(1);
    }),
  );

  it.effect("does not let an offline remote delay the next report to the primary", () =>
    Effect.gen(function* () {
      const primaryId = EnvironmentId.make("environment-primary-offline-remote-test");
      const remoteId = EnvironmentId.make("environment-remote-offline-test");
      const entries = yield* SubscriptionRef.make(
        new Map([
          [primaryId, { target: { _tag: "PrimaryConnectionTarget" as const } }],
          [remoteId, { target: { _tag: "BearerConnectionTarget" as const } }],
        ]),
      );
      const primaryReports: Array<unknown> = [];
      const primarySession = yield* SubscriptionRef.make<Option.Option<unknown>>(
        Option.some({
          client: {
            [WS_METHODS.serverReportClientActivity]: (input: unknown) =>
              Effect.sync(() => {
                primaryReports.push(input);
              }),
          },
        }),
      );
      const offlineSession = yield* SubscriptionRef.make<Option.Option<unknown>>(Option.none());
      const registry = EnvironmentRegistry.EnvironmentRegistry.of({
        entries,
        run: <A, E, R>(environmentId: EnvironmentId, effect: Effect.Effect<A, E, R>) =>
          Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, {
            target: { environmentId, label: "test" },
            session: environmentId === primaryId ? primarySession : offlineSession,
          } as unknown as EnvironmentSupervisor.EnvironmentSupervisor["Service"]),
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);

      yield* Layer.build(
        layer.pipe(Layer.provide(Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry))),
      );
      yield* TestClock.adjust("1 second");
      expect(primaryReports).toHaveLength(1);

      (window as unknown as EventTarget).dispatchEvent(new Event("focus"));
      yield* TestClock.adjust("1 second");
      expect(primaryReports).toHaveLength(2);
    }),
  );

  it.effect("reports notchDisplay only to the primary environment", () =>
    Effect.gen(function* () {
      const baseWindow = window as unknown as Record<string, unknown>;
      vi.stubGlobal("window", {
        ...baseWindow,
        desktopBridge: {
          getNotchLayout: () => Promise.resolve(null),
          getClientPlatform: () => "darwin",
          onNotchAccessibilityChange: () => () => {},
        },
      });
      const primaryId = EnvironmentId.make("environment-primary-notch-test");
      const remoteId = EnvironmentId.make("environment-remote-notch-test");
      const entries = yield* SubscriptionRef.make(
        new Map([
          [primaryId, { target: { _tag: "PrimaryConnectionTarget" as const } }],
          [remoteId, { target: { _tag: "BearerConnectionTarget" as const } }],
        ]),
      );
      const reports: Array<Record<string, unknown>> = [];
      const session = yield* SubscriptionRef.make<Option.Option<unknown>>(
        Option.some({
          client: {
            [WS_METHODS.serverReportClientActivity]: (input: unknown) =>
              Effect.sync(() => {
                reports.push(input as Record<string, unknown>);
              }),
          },
        }),
      );
      const registry = EnvironmentRegistry.EnvironmentRegistry.of({
        entries,
        run: <A, E, R>(environmentId: EnvironmentId, effect: Effect.Effect<A, E, R>) =>
          Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, {
            target: { environmentId, label: "test" },
            session,
          } as unknown as EnvironmentSupervisor.EnvironmentSupervisor["Service"]),
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);

      yield* Layer.build(
        layer.pipe(Layer.provide(Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry))),
      );
      yield* TestClock.adjust("1 second");

      const primaryReport = reports.find((report) => report.environmentId === primaryId);
      const remoteReport = reports.find((report) => report.environmentId === remoteId);
      expect(primaryReport?.notchDisplay).toBe("main");
      expect(remoteReport).toBeDefined();
      expect(remoteReport?.notchDisplay).toBeUndefined();
      expect("notchDisplay" in remoteReport!).toBe(false);
    }),
  );

  it.effect("reports notch decision settings only to the primary environment", () =>
    Effect.gen(function* () {
      const baseWindow = window as unknown as Record<string, unknown>;
      vi.stubGlobal("window", {
        ...baseWindow,
        desktopBridge: {
          getNotchLayout: () => Promise.resolve(null),
          getClientPlatform: () => "darwin",
          onNotchAccessibilityChange: () => () => {},
        },
      });
      const primaryId = EnvironmentId.make("environment-primary-notch-settings-test");
      const remoteId = EnvironmentId.make("environment-remote-notch-settings-test");
      const entries = yield* SubscriptionRef.make(
        new Map([
          [primaryId, { target: { _tag: "PrimaryConnectionTarget" as const } }],
          [remoteId, { target: { _tag: "BearerConnectionTarget" as const } }],
        ]),
      );
      const reports: Array<Record<string, unknown>> = [];
      const session = yield* SubscriptionRef.make<Option.Option<unknown>>(
        Option.some({
          client: {
            [WS_METHODS.serverReportClientActivity]: (input: unknown) =>
              Effect.sync(() => {
                reports.push(input as Record<string, unknown>);
              }),
          },
        }),
      );
      const registry = EnvironmentRegistry.EnvironmentRegistry.of({
        entries,
        run: <A, E, R>(environmentId: EnvironmentId, effect: Effect.Effect<A, E, R>) =>
          Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, {
            target: { environmentId, label: "test" },
            session,
          } as unknown as EnvironmentSupervisor.EnvironmentSupervisor["Service"]),
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);

      yield* Layer.build(
        layer.pipe(Layer.provide(Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry))),
      );
      yield* TestClock.adjust("1 second");

      const initialPrimaryReport = reports.find((report) => report.environmentId === primaryId);
      const initialRemoteReport = reports.find((report) => report.environmentId === remoteId);
      expect(initialPrimaryReport).toBeDefined();
      expect(initialPrimaryReport?.notchSettings).toBeUndefined();
      expect("notchSettings" in initialPrimaryReport!).toBe(false);
      expect(initialRemoteReport).toBeDefined();
      expect("notchSettings" in initialRemoteReport!).toBe(false);

      setNotchDecisionSettings({ enabled: true, surface: "both", silent: true, expiryMinutes: 15 });
      yield* TestClock.adjust("25 seconds");

      const primaryReports = reports.filter((report) => report.environmentId === primaryId);
      const remoteReports = reports.filter((report) => report.environmentId === remoteId);
      const primaryReport = primaryReports.at(-1);
      expect(primaryReports.length).toBeGreaterThan(1);
      expect(primaryReport?.notchSettings).toEqual({
        enabled: true,
        surface: "both",
        silent: true,
        expiryMinutes: 15,
      });
      expect(remoteReports.every((report) => !("notchSettings" in report))).toBe(true);
      setNotchDecisionSettings(DEFAULT_NOTCH_DECISION_SETTINGS);
    }),
  );

  it.effect("keeps reporting after a report never settles", () =>
    Effect.gen(function* () {
      const entries = yield* SubscriptionRef.make(
        new Map([
          [
            EnvironmentId.make("environment-reporter-test"),
            { target: { _tag: "PrimaryConnectionTarget" as const } },
          ],
        ]),
      );
      let calls = 0;
      const registry = EnvironmentRegistry.EnvironmentRegistry.of({
        entries,
        run: () => {
          calls += 1;
          return calls === 1 ? Effect.never : Effect.void;
        },
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);

      yield* Layer.build(
        layer.pipe(Layer.provide(Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry))),
      );
      yield* TestClock.adjust("1 second");
      expect(calls).toBe(1);

      yield* TestClock.adjust("25 seconds");
      expect(calls).toBe(2);
    }),
  );
});

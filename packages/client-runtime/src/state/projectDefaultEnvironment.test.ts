import { describe, expect, it } from "vite-plus/test";

import {
  resolveProjectDefaultHost,
  withProjectDefaultEnvironment,
  type ProjectDefaultHostEnvironment,
} from "./projectDefaultEnvironment.ts";

const connected: ProjectDefaultHostEnvironment = { connected: true, hasReadyProvider: true };

function resolve(
  defaultEnvironmentId: string | undefined,
  environments: Record<string, ProjectDefaultHostEnvironment>,
  members: ReadonlyArray<string> = ["mac", "ovh"],
) {
  return resolveProjectDefaultHost({
    defaultEnvironmentId,
    memberEnvironmentIds: new Set(members),
    environments: new Map(Object.entries(environments)),
  });
}

describe("resolveProjectDefaultHost", () => {
  it("reports no default when none is stored", () => {
    expect(resolve(undefined, { mac: connected })).toEqual({ kind: "none" });
  });

  it("is ready when the host is connected, holds the project and has a provider", () => {
    expect(resolve("ovh", { mac: connected, ovh: connected })).toEqual({
      kind: "ready",
      environmentId: "ovh",
    });
  });

  it("keeps the selection and reports offline while the host is not connected", () => {
    expect(
      resolve("ovh", { mac: connected, ovh: { connected: false, hasReadyProvider: true } }),
    ).toEqual({ kind: "offline", environmentId: "ovh" });
  });

  it("reports a host that is no longer paired without dropping it", () => {
    expect(resolve("ovh", { mac: connected })).toEqual({ kind: "unpaired", environmentId: "ovh" });
  });

  it("reports a host that does not hold the project", () => {
    expect(resolve("ovh", { mac: connected, ovh: connected }, ["mac"])).toEqual({
      kind: "missing-project",
      environmentId: "ovh",
    });
  });

  it("reports a connected host with no ready provider but tolerates unreported providers", () => {
    expect(resolve("ovh", { ovh: { connected: true, hasReadyProvider: false } })).toEqual({
      kind: "missing-provider",
      environmentId: "ovh",
    });
    expect(resolve("ovh", { ovh: { connected: true, hasReadyProvider: null } })).toEqual({
      kind: "ready",
      environmentId: "ovh",
    });
  });
});

describe("withProjectDefaultEnvironment", () => {
  it("sets, changes and removes one project without touching others", () => {
    const start = { a: "mac" };
    const set = withProjectDefaultEnvironment(start, "b", "ovh");
    expect(set).toEqual({ a: "mac", b: "ovh" });
    expect(withProjectDefaultEnvironment(set, "b", "mac")).toEqual({ a: "mac", b: "mac" });
    expect(withProjectDefaultEnvironment(set, "b", null)).toEqual({ a: "mac" });
    expect(start).toEqual({ a: "mac" });
    expect(withProjectDefaultEnvironment(undefined, "b", null)).toEqual({});
  });
});

import { EnvironmentId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";

const mac = EnvironmentId.make("mac");
const ovh = EnvironmentId.make("ovh");

const store = vi.hoisted(() => {
  let settings: ClientSettings | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => settings!,
    set(next: ClientSettings) {
      settings = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});
const hosts = vi.hoisted(() => ({
  phases: new Map<string, string>(),
  providers: new Map<string, boolean>(),
}));

vi.mock(import("~/hooks/useSettings"), async (original) => ({
  ...(await original()),
  useClientSettings: ((selector: (settings: ClientSettings) => unknown) =>
    selector(useSyncExternalStore(store.subscribe, store.get))) as never,
  persistClientSettingsUpdate: (async (update: (current: ClientSettings) => ClientSettings) => {
    store.set(update(store.get()));
    return store.get();
  }) as never,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({
    environments: [mac, ovh].flatMap((environmentId) =>
      hosts.phases.has(environmentId)
        ? [
            {
              environmentId,
              label: environmentId === mac ? "Rama's Mac" : "OVH host",
              connection: { phase: hosts.phases.get(environmentId) },
            },
          ]
        : [],
    ),
  })) as never,
  useEnvironmentProviders: (() =>
    new Map(
      [...hosts.providers].map(([id, ready]) => [
        id,
        [{ enabled: true, installed: true, status: ready ? "ready" : "error" }],
      ]),
    )) as never,
}));

import { ProjectDefaultHostSetting } from "./ProjectDefaultHostSetting";

const PROJECT = "github.com/ram4-dev/r4code";

function arrange(options: {
  stored?: string;
  phases?: Record<string, string>;
  providers?: Record<string, boolean>;
}) {
  store.set({
    ...DEFAULT_CLIENT_SETTINGS,
    projectDefaultEnvironments: options.stored ? { [PROJECT]: options.stored } : {},
  });
  hosts.phases = new Map(Object.entries(options.phases ?? { mac: "connected", ovh: "connected" }));
  hosts.providers = new Map(Object.entries(options.providers ?? { mac: true, ovh: true }));
}

const mount = () =>
  render(<ProjectDefaultHostSetting projectKey={PROJECT} memberEnvironmentIds={[mac, ovh]} />);

describe("ProjectDefaultHostSetting", () => {
  it("chooses, changes and removes the default machine", async () => {
    arrange({});
    await using screen = await mount();
    await expect.element(screen.getByText("No default").first()).toBeInTheDocument();

    await page.getByRole("combobox", { name: "Default machine" }).click();
    await page.getByRole("option", { name: "OVH host" }).click();
    expect(store.get().projectDefaultEnvironments).toEqual({ [PROJECT]: ovh });
    await expect
      .element(screen.getByText("OVH host is connected and hosts new threads."))
      .toBeInTheDocument();

    await page.getByRole("combobox", { name: "Default machine" }).click();
    await page.getByRole("option", { name: "Rama's Mac" }).click();
    expect(store.get().projectDefaultEnvironments).toEqual({ [PROJECT]: mac });

    await page.getByRole("button", { name: "Remove the default machine" }).click();
    expect(store.get().projectDefaultEnvironments).toEqual({});
  });

  it("keeps an offline default selected and says so", async () => {
    arrange({ stored: ovh, phases: { mac: "connected", ovh: "backoff" } });
    await using screen = await mount();
    await expect.element(screen.getByText(/OVH host is offline/)).toBeInTheDocument();
    expect(store.get().projectDefaultEnvironments).toEqual({ [PROJECT]: ovh });

    hosts.phases.set(ovh, "connected");
    await act(async () => store.set({ ...store.get() }));
    await expect
      .element(screen.getByText("OVH host is connected and hosts new threads."))
      .toBeInTheDocument();
    expect(store.get().projectDefaultEnvironments).toEqual({ [PROJECT]: ovh });
  });

  it("keeps the choice when the host is unpaired and when it has no ready provider", async () => {
    arrange({ stored: ovh, phases: { mac: "connected" } });
    await using screen = await mount();
    await expect
      .element(screen.getByText(/not paired with the default machine/))
      .toBeInTheDocument();
    expect(store.get().projectDefaultEnvironments).toEqual({ [PROJECT]: ovh });

    hosts.phases.set(ovh, "connected");
    hosts.providers.set(ovh, false);
    await act(async () => store.set({ ...store.get() }));
    await expect.element(screen.getByText("OVH host has no ready provider.")).toBeInTheDocument();
  });
});

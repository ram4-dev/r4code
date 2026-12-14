import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { listAgentTools, resolveAgentTools } from "./resolveAgentTools.ts";

const projectId = ProjectId.make("project-a");
const claude = ProviderInstanceId.make("claudeAgent");
const codex = ProviderInstanceId.make("codex");

const skill = (name: string, enabled = true) => ({ name, path: `/skills/${name}`, enabled });
const provider = (
  instanceId: ProviderInstanceId,
  skills: ReturnType<typeof skill>[],
): ServerProvider => ({ instanceId, skills }) as unknown as ServerProvider;

const settings = {
  ...DEFAULT_SERVER_SETTINGS,
  mcpServers: {
    github: {
      enabled: false,
      transport: { type: "http", url: "https://api.example.com/mcp", headers: [] },
    },
    docs: {
      enabled: true,
      transport: { type: "stdio", command: "node", args: ["docs.mjs"], env: [] },
    },
  },
  disabledSkills: ["grill-me"],
  projectSettingsOverrides: {
    [projectId]: {
      mcpServers: {
        tracker: {
          enabled: true,
          transport: { type: "stdio", command: "tracker-mcp", args: [], env: [] },
        },
      },
    },
  },
} satisfies ServerSettings;

describe("listAgentTools", () => {
  it("shows the thread's switches next to what settings give", () => {
    const overrides = { mcpServers: { github: true, docs: false }, skills: { "grill-me": true } };
    const listed = listAgentTools({
      settings,
      projectId,
      overrides,
      providers: [
        provider(claude, [skill("grill-me"), skill("Review"), skill("off-in-provider", false)]),
        provider(codex, [skill("review")]),
      ],
    });

    expect(listed.mcpServers).toEqual([
      {
        name: "docs",
        summary: "node docs.mjs",
        definedBy: "settings",
        settingsEnabled: true,
        enabled: false,
      },
      {
        name: "github",
        summary: "https://api.example.com/mcp",
        definedBy: "settings",
        settingsEnabled: false,
        enabled: true,
      },
      {
        name: "tracker",
        summary: "tracker-mcp",
        definedBy: "project",
        settingsEnabled: true,
        enabled: true,
      },
    ]);
    // Skills are one row per name across providers; one a provider turned off is not offered.
    expect(listed.skills).toEqual([
      { name: "grill-me", providers: [claude], settingsEnabled: false, enabled: true },
      { name: "Review", providers: [claude, codex], settingsEnabled: true, enabled: true },
    ]);
    // Sessions get the same answer the list shows.
    expect(
      resolveAgentTools(settings, projectId, overrides).servers.map((server) => server.name),
    ).toEqual(["github", "tracker"]);
  });
});

const sharedProject = {
  ...settings,
  projectSettingsOverrides: {
    [projectId]: {
      mcpServers: {
        ops: {
          enabled: true,
          transport: {
            type: "http",
            url: "https://ops.example.com/mcp",
            headers: [{ name: "Authorization", value: "Bearer sk-live-123", sensitive: true }],
          },
        },
        cal: {
          enabled: true,
          transport: {
            type: "http",
            url: "https://cal.example.com/mcp",
            headers: [],
            oauth: { clientId: "t3-code" },
          },
        },
        tracker: {
          enabled: true,
          transport: { type: "stdio", command: "tracker-mcp", args: ["--loose"], env: [] },
        },
      },
    },
  },
} satisfies ServerSettings;

describe("resolveAgentTools for a bot's run", () => {
  const overrides = { mcpServers: { tracker: true } };

  it("keeps only the servers the bot ticked", () => {
    expect(
      resolveAgentTools(sharedProject, projectId, overrides, { enabledByOverridesOnly: true })
        .servers,
    ).toEqual([
      {
        name: "tracker",
        transport: { type: "stdio", command: "tracker-mcp", args: ["--loose"], env: [] },
      },
    ]);
  });

  it("keeps a ticked server's stored secret", () => {
    expect(
      resolveAgentTools(
        sharedProject,
        projectId,
        { mcpServers: { ops: true } },
        { enabledByOverridesOnly: true },
      ).servers,
    ).toEqual([
      {
        name: "ops",
        transport: {
          type: "http",
          url: "https://ops.example.com/mcp",
          headers: [{ name: "Authorization", value: "Bearer sk-live-123", sensitive: true }],
        },
      },
    ]);
  });

  it("admits no project server when the bot ticked none", () => {
    expect(
      resolveAgentTools(sharedProject, projectId, {}, { enabledByOverridesOnly: true }).servers,
    ).toEqual([]);
    expect(
      resolveAgentTools(sharedProject, projectId, undefined, { enabledByOverridesOnly: true })
        .servers,
    ).toEqual([]);
    expect(
      resolveAgentTools(sharedProject, projectId, {}).servers.map((server) => server.name),
    ).toEqual(["cal", "docs", "ops", "tracker"]);
  });

  it("leaves a thread no bot owns inheriting the whole project", () => {
    expect(
      resolveAgentTools(sharedProject, projectId, overrides).servers.map((server) => server.name),
    ).toEqual(["cal", "docs", "ops", "tracker"]);
  });
});

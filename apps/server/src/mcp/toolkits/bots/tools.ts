import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ProjectBotCreateInput,
  ProjectBotResult,
  ProjectBotSetStatusInput,
  ProjectBotUpdateInput,
  ProjectBotsSnapshot,
  ProjectId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ProjectBotRegistry from "../../../bots/ProjectBotRegistry.ts";
import * as ProjectBots from "../../../bots/ProjectBots.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  ProjectBots.ProjectBots,
  ProjectBotRegistry.ProjectBotRegistry,
];

const projectId = Schema.optional(ProjectId).annotate({
  description: "The bots' project. Defaults to your thread's project.",
});

const botSettings = {
  name: ProjectBotCreateInput.fields.name,
  instructions: ProjectBotCreateInput.fields.instructions,
  modelSelection: ProjectBotCreateInput.fields.modelSelection,
  runtimeMode: ProjectBotCreateInput.fields.runtimeMode,
  interactionMode: ProjectBotCreateInput.fields.interactionMode,
  toolOverrides: ProjectBotCreateInput.fields.toolOverrides,
  credentialRefs: ProjectBotCreateInput.fields.credentialRefs,
  maxConcurrentRuns: ProjectBotCreateInput.fields.maxConcurrentRuns,
};

const BotListTool = Tool.make("t3_bot_list", {
  description:
    "List a project's bots, runs, events. Anyone who can read the project may list them; projectId defaults to your thread's project. For a linked environment, pass environmentId and its projectId.",
  parameters: Schema.Struct({ environmentId: OrchestratorMcpEnvironmentTarget, projectId }),
  success: ProjectBotsSnapshot,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "List project bots")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BotCreateTool = Tool.make("t3_bot_create", {
  description:
    "Create a project bot. Owner-only: live full-access/default thread or MCP client, not a linked environment or bot run.",
  parameters: Schema.Struct({ projectId, ...botSettings }),
  success: ProjectBotResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Create a project bot")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false);

const BotUpdateTool = Tool.make("t3_bot_update", {
  description:
    "Update a project bot's settings, and optionally its notes when notesVersion matches. Owner-only: live full-access/default thread or MCP client, not a linked environment or bot run.",
  parameters: Schema.Struct({
    projectId,
    botId: ProjectBotUpdateInput.fields.botId,
    ...botSettings,
    notes: ProjectBotUpdateInput.fields.notes,
    notesVersion: ProjectBotUpdateInput.fields.notesVersion,
  }),
  success: ProjectBotResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Update a project bot")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false);

const BotSetStatusTool = Tool.make("t3_bot_set_status", {
  description:
    "Set a project bot's status to active, paused or archived. Owner-only: live full-access/default thread or MCP client, not a linked environment or bot run.",
  parameters: Schema.Struct({
    projectId,
    botId: ProjectBotSetStatusInput.fields.botId,
    status: ProjectBotSetStatusInput.fields.status,
  }),
  success: ProjectBotResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Set a project bot's status")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const BotToolkit = Toolkit.make(BotListTool, BotCreateTool, BotUpdateTool, BotSetStatusTool);

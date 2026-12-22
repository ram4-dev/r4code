import { ProjectId } from "@t3tools/contracts";

export type ChannelBinding =
  | { readonly kind: "bound"; readonly projectId: ProjectId }
  | { readonly kind: "conflicted"; readonly projectIds: ReadonlyArray<ProjectId> };

export interface ChannelSender {
  readonly projectId: ProjectId | undefined;
}

export const channelBindingFromRow = (row: {
  readonly project_id: string | null;
  readonly conflict_json: string | null;
}): ChannelBinding =>
  row.project_id !== null
    ? { kind: "bound", projectId: ProjectId.make(row.project_id) }
    : {
        kind: "conflicted",
        projectIds: (JSON.parse(row.conflict_json ?? "[]") as ReadonlyArray<string>).map((id) =>
          ProjectId.make(id),
        ),
      };

const projectList = (ids: ReadonlyArray<ProjectId>) =>
  ids.length === 0 ? "another project" : ids.join(", ");

export const channelWaitOtherProjectMessage = (
  workflow: string,
  channel: string,
  channelProject: ProjectId,
  runProject: ProjectId,
) =>
  `Channel "${channel}" of workflow "${workflow}" belongs to project ${channelProject}, so a run for project ${runProject} cannot wait on it. A workflow channel cannot span more than one project.`;

export const channelWaitWithoutProjectMessage = (
  workflow: string,
  channel: string,
  channelProject: ProjectId,
) =>
  `Channel "${channel}" of workflow "${workflow}" belongs to project ${channelProject}, and this run has no project. A workflow channel cannot span more than one project.`;

export const channelConflictedMessage = (
  workflow: string,
  channel: string,
  projectIds: ReadonlyArray<ProjectId>,
) =>
  `Channel "${channel}" of workflow "${workflow}" already spans projects ${projectList(projectIds)}. A workflow channel cannot span more than one project; once its open waits are closed and its buffered signals are gone, the next project-scoped wait or signal releases it to that project.`;

export const channelMemberOtherProjectMessage = (workflow: string, channel: string) =>
  `Channel "${channel}" of workflow "${workflow}" belongs to another project, and the member this action acts for cannot edit it. A workflow channel cannot span more than one project.`;

export const channelAmbiguousMemberMessage = (workflow: string, channel: string) =>
  `Channel "${channel}" of workflow "${workflow}" is not bound to one project, and the member this action acts for can edit more than one project. A workflow channel cannot span more than one project; address the signal by runId and wait, or signal after a run in its project opens the channel.`;

export const channelSenderOtherProjectMessage = (
  workflow: string,
  channel: string,
  channelProject: ProjectId,
  senderProject: ProjectId | undefined,
) =>
  `Channel "${channel}" of workflow "${workflow}" belongs to project ${channelProject}, so a run ${
    senderProject === undefined ? "with no project" : `from project ${senderProject}`
  } cannot signal it. A workflow channel cannot span more than one project.`;

export const channelBufferConflictedMessage = (
  workflow: string,
  channel: string,
  projectIds: ReadonlyArray<ProjectId>,
) =>
  `Channel "${channel}" of workflow "${workflow}" already spans projects ${projectList(projectIds)} and cannot keep signals until it is released. A workflow channel cannot span more than one project.`;

export const channelSignalWithoutProjectMessage = (workflow: string, channel: string) =>
  `Channel "${channel}" of workflow "${workflow}" belongs to a project, and this run has no project. A workflow channel cannot span more than one project.`;

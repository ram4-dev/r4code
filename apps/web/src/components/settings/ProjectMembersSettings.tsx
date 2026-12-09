import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type AuthPairingCredentialResult,
  type EnvironmentId,
  PROJECT_MEMBER_NAME_MAX_LENGTH,
  type ProjectId,
  type ProjectMember,
  type ProjectMemberRole,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { LinkIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { m as resolveMessage } from "~/i18n/messages";
import { useProjects } from "~/state/entities";
import { projectMemberEnvironment } from "~/state/projectMembers";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type Access = ProjectMemberRole | "none";

interface DraftMember {
  readonly memberId?: string;
  readonly name: string;
  readonly roles: ReadonlyMap<ProjectId, ProjectMemberRole>;
}

const draftFrom = (member: ProjectMember): DraftMember => ({
  memberId: member.memberId,
  name: member.name,
  roles: new Map(member.grants.map((grant) => [grant.projectId, grant.role])),
});

const failureMessage = (
  result: Parameters<typeof squashAtomCommandFailure>[0],
  fallback: string,
) => {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error
    ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
    : fallback;
};

/** Settings > Access: people let into some projects, each as a viewer or an editor. */
export function ProjectMembersSettings({
  environmentId,
  canWrite,
  onPairingLinkCreated,
}: {
  readonly environmentId: EnvironmentId;
  readonly canWrite: boolean;
  readonly onPairingLinkCreated: (result: AuthPairingCredentialResult) => void;
}) {
  const gt = useGT();
  const search = useSearchableSetting()("project-members");
  const members = useEnvironmentQuery(
    projectMemberEnvironment.list({ environmentId, input: {} }),
    useMessages(),
  );
  const projects = useProjects().filter(
    (project) => project.environmentId === environmentId && project.isScratch !== true,
  );
  const projectTitles = new Map(projects.map((project) => [project.id, project.title]));
  const upsert = useAtomCommand(projectMemberEnvironment.upsert, { reportFailure: false });
  const remove = useAtomCommand(projectMemberEnvironment.remove, { reportFailure: false });
  const createPairing = useAtomCommand(projectMemberEnvironment.createPairing, {
    // The answer is a credential; keep it out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  const [draft, setDraft] = useState<DraftMember | null>(null);
  const [busy, setBusy] = useState(false);

  const roleLabel = (role: Access) =>
    role === "editor" ? gt`Editor` : role === "viewer" ? gt`Viewer` : gt`No access`;

  const showError = (title: string, description: string) =>
    toastManager.add(stackedThreadToast({ type: "error", title, description }));

  const save = async () => {
    if (draft === null || draft.name.trim().length === 0) return;
    setBusy(true);
    const result = await upsert({
      environmentId,
      input: {
        ...(draft.memberId === undefined ? {} : { memberId: draft.memberId }),
        name: draft.name.trim(),
        grants: [...draft.roles].map(([projectId, role]) => ({ projectId, role })),
      },
    });
    setBusy(false);
    if (result._tag === "Success") setDraft(null);
    else if (!isAtomCommandInterrupted(result)) {
      showError(gt`Could not save member`, failureMessage(result, gt`Failed to update members.`));
    }
  };

  const removeMember = async (member: ProjectMember) => {
    const result = await remove({ environmentId, input: { memberId: member.memberId } });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      showError(gt`Could not remove member`, failureMessage(result, gt`Failed to update members.`));
    }
  };

  const pair = async (member: ProjectMember) => {
    const result = await createPairing({ environmentId, input: { memberId: member.memberId } });
    if (result._tag === "Success") {
      onPairingLinkCreated(result.value);
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: gt`Pairing link created`,
          description: gt`Copy it from Authorized clients and send it to ${{ name: member.name }}.`,
        }),
      );
    } else if (!isAtomCommandInterrupted(result)) {
      showError(
        gt`Could not create pairing link`,
        failureMessage(result, gt`Failed to create pairing URL.`),
      );
    }
  };

  const list = members.data?.members ?? [];
  return (
    <SettingsSection
      id={search.id}
      title={search.title}
      description={
        <T>
          People you let into some projects. A viewer reads a project's threads; an editor also runs
          them. Members get no terminal, files or settings, and you keep every project.
        </T>
      }
      headerAction={
        canWrite ? (
          <Button
            size="xs"
            variant="default"
            onClick={() => setDraft({ name: "", roles: new Map() })}
          >
            <PlusIcon className="size-3" />
            <T>Add member</T>
          </Button>
        ) : undefined
      }
    >
      {members.error !== null ? (
        <p className="px-4 py-3 text-xs text-destructive">{members.error}</p>
      ) : list.length === 0 ? (
        <p className="px-4 py-3 text-xs text-muted-foreground">
          <T>No members yet. Only you and the clients you paired can open these projects.</T>
        </p>
      ) : (
        list.map((member) => (
          <div
            key={member.memberId}
            className="flex flex-col gap-2 border-t px-4 py-3 first:border-t-0 sm:flex-row sm:items-center"
            data-testid="project-member-row"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-foreground">{member.name}</p>
              <p className="text-xs text-muted-foreground">
                {member.grants.length === 0 ? (
                  <T>No projects</T>
                ) : (
                  member.grants
                    .map(
                      (grant) =>
                        `${projectTitles.get(grant.projectId) ?? grant.projectId} · ${roleLabel(grant.role)}`,
                    )
                    .join(", ")
                )}
                {member.sessionCount > 0 ? (
                  <>
                    {" · "}
                    <T>
                      <Var>{member.sessionCount}</Var> connected
                    </T>
                  </>
                ) : null}
              </p>
            </div>
            {canWrite ? (
              <div className="flex shrink-0 items-center gap-2">
                <Button size="xs" variant="outline" onClick={() => void pair(member)}>
                  <LinkIcon className="size-3" />
                  <T>Pairing link</T>
                </Button>
                <Button size="xs" variant="outline" onClick={() => setDraft(draftFrom(member))}>
                  <PencilIcon className="size-3" />
                  <T>Edit</T>
                </Button>
                <Button
                  size="xs"
                  variant="destructive-outline"
                  onClick={() => void removeMember(member)}
                >
                  <Trash2Icon className="size-3" />
                  <T>Remove</T>
                </Button>
              </div>
            ) : null}
          </div>
        ))
      )}
      <Dialog open={draft !== null} onOpenChange={(open) => (open ? undefined : setDraft(null))}>
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {draft?.memberId === undefined ? <T>Add member</T> : <T>Edit member</T>}
            </DialogTitle>
            <DialogDescription>
              <T>
                Choose what this person can do in each project. Removing a project ends their access
                to it at once, on every device they paired.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium text-foreground">
                  <T>Name</T>
                </span>
                <Input
                  value={draft?.name ?? ""}
                  maxLength={PROJECT_MEMBER_NAME_MAX_LENGTH}
                  onChange={(event) =>
                    setDraft((current) =>
                      current === null ? current : { ...current, name: event.target.value },
                    )
                  }
                  placeholder={gt`e.g. Ana`}
                  disabled={busy}
                  autoFocus
                />
              </label>
              <section className="space-y-2">
                <h3 className="text-xs font-medium text-foreground">
                  <T>Projects</T>
                </h3>
                {projects.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    <T>This environment has no projects yet.</T>
                  </p>
                ) : (
                  projects.map((project) => {
                    const access: Access = draft?.roles.get(project.id) ?? "none";
                    return (
                      <div key={project.id} className="flex items-center justify-between gap-3">
                        <span className="min-w-0 truncate text-sm">{project.title}</span>
                        <Select
                          value={access}
                          disabled={busy}
                          onValueChange={(next) => {
                            if (next === null) return;
                            setDraft((current) => {
                              if (current === null) return current;
                              const roles = new Map(current.roles);
                              if (next === "none") roles.delete(project.id);
                              else roles.set(project.id, next as ProjectMemberRole);
                              return { ...current, roles };
                            });
                          }}
                        >
                          <SelectTrigger
                            className="w-36"
                            aria-label={gt`Access to ${{ project: project.title }}`}
                          >
                            <SelectValue>{roleLabel(access)}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup alignItemWithTrigger={false}>
                            {(["none", "viewer", "editor"] as const).map((option) => (
                              <SelectItem key={option} value={option}>
                                {roleLabel(option)}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </div>
                    );
                  })
                )}
              </section>
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDraft(null)} disabled={busy}>
              <T>Cancel</T>
            </Button>
            <Button
              onClick={() => void save()}
              disabled={busy || (draft?.name.trim().length ?? 0) === 0}
            >
              <T>Save</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </SettingsSection>
  );
}

import { errorDisplayMessage, thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type EnvironmentId,
  type ModelSelection,
  PROJECT_BOT_MAX_CONCURRENT_RUNS,
  PROJECT_BOT_NAME_MAX_LENGTH,
  type ProjectBot,
  ProjectBotError,
  type ProjectBotEvent,
  type ProjectBotRun,
  type ProjectBotStatus,
  type ProjectId,
  type RuntimeMode,
  boardHandleBase,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages, Var } from "gt-react";
import { useState, type ReactNode } from "react";

import { useClientSettings, useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useProjects } from "../../state/entities";
import { projectBotsEnvironment } from "../../state/projectBots";
import { useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatShortTimestamp } from "../../timestampFormat";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { runtimeModeConfig, runtimeModeOptions } from "../chat/runtimeModeConfig";
import { scheduledTaskDefaultModel } from "../settings/scheduledTasksSettings.logic";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../settings/settingsLayout";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";

const ACTIVITY_SHOWN = 8;
const CREDENTIAL_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const isProjectBotError = Schema.is(ProjectBotError);

/** A project's bots on its board: who they are, what they are doing, and the owner's controls. */
export function BoardBots(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly mayPost: boolean;
}) {
  const gt = useGT();
  const target = { environmentId: props.environmentId, input: { projectId: props.projectId } };
  const botsQuery = useEnvironmentQuery(projectBotsEnvironment.snapshot(target));
  const snapshot = botsQuery.data;
  const mayManage = useAtomValue(projectBotsEnvironment.create.permissionAtom(props.environmentId));
  const setStatus = useAtomCommand(projectBotsEnvironment.setStatus, { label: "bot status" });
  const [editing, setEditing] = useState<ProjectBot | "new" | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const bots = snapshot?.bots ?? [];
  const archived = bots.filter((bot) => bot.status === "archived");
  const shown = bots.filter((bot) => showArchived || bot.status !== "archived");

  const changeStatus = (bot: ProjectBot, status: ProjectBotStatus) =>
    void setStatus({
      environmentId: props.environmentId,
      input: { projectId: props.projectId, botId: bot.botId, status },
    });

  return (
    <section
      aria-label={gt`Bots`}
      className="max-h-[40vh] shrink-0 overflow-y-auto border-b scrollbar-gutter-both"
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-5 py-3">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-medium">
            <T>Bots</T>
          </h2>
          {archived.length === 0 ? null : (
            <Button variant="ghost" size="xs" onClick={() => setShowArchived(!showArchived)}>
              {showArchived ? gt`Hide archived` : gt`Show archived (${archived.length})`}
            </Button>
          )}
          {mayManage && snapshot !== null ? (
            <Button
              variant="outline"
              size="sm"
              className="ms-auto"
              onClick={() => setEditing("new")}
            >
              <T>New bot</T>
            </Button>
          ) : null}
        </div>
        {snapshot === null ? (
          botsQuery.error !== null ? (
            <div className="flex items-center gap-2">
              <p className="text-xs text-destructive">
                <T>
                  Couldn't load the bots: <Var>{botsQuery.error}</Var>
                </T>
              </p>
              <Button variant="ghost" size="xs" onClick={() => botsQuery.refresh()}>
                <T>Retry</T>
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              <T>Loading the bots…</T>
            </p>
          )
        ) : bots.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {mayManage ? (
              <T>
                No bots yet. Choose New bot to create one with a name, instructions and a harness.
                Then mention it on the board with @name and it runs for you.
              </T>
            ) : props.mayPost ? (
              <T>
                No bots yet. The project's owner creates bots here with New bot. Once one exists,
                mention it on the board with @name and it runs for you.
              </T>
            ) : (
              <T>
                No bots yet. The project's owner creates bots here with New bot. Once one exists, an
                editor can mention it on the board with @name to run it.
              </T>
            )}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {shown.map((bot) => (
              <BotRow
                key={bot.botId}
                environmentId={props.environmentId}
                bot={bot}
                runs={snapshot.runs.filter((run) => run.botId === bot.botId)}
                events={snapshot.events.filter((event) => event.botId === bot.botId)}
                mayManage={mayManage}
                onEdit={() => setEditing(bot)}
                onStatus={(status) => changeStatus(bot, status)}
              />
            ))}
          </ul>
        )}
      </div>
      {editing === null ? null : (
        <BotEditor
          environmentId={props.environmentId}
          projectId={props.projectId}
          bot={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </section>
  );
}

function BotRow(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: ProjectBot;
  readonly runs: ReadonlyArray<ProjectBotRun>;
  readonly events: ReadonlyArray<ProjectBotEvent>;
  readonly mayManage: boolean;
  readonly onEdit: () => void;
  readonly onStatus: (status: ProjectBotStatus) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const { bot } = props;
  const running = props.runs.filter((run) => run.status === "running").length;
  const queued = props.runs.filter((run) => run.status === "queued").length;
  const statusBadge =
    bot.status === "active" ? (
      <Badge variant="success" size="sm">
        {gt({ context: "bot status" })`Active`}
      </Badge>
    ) : bot.status === "paused" ? (
      <Badge variant="warning" size="sm">
        {gt({ context: "bot status" })`Paused`}
      </Badge>
    ) : (
      <Badge variant="secondary" size="sm">
        {gt({ context: "bot status" })`Archived`}
      </Badge>
    );
  return (
    <li className="rounded-md border p-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{bot.name}</span>
        <span className="text-xs text-muted-foreground">@{boardHandleBase(bot.name)}</span>
        {statusBadge}
        <span className="text-xs text-muted-foreground">
          {bot.modelSelection.model} ·{" "}
          {gt`${running} of ${bot.maxConcurrentRuns} running, ${queued} queued`}
        </span>
        <div className="ms-auto flex items-center gap-1">
          <Button variant="ghost" size="xs" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? gt`Hide activity` : gt`Activity`}
          </Button>
          {props.mayManage ? (
            <>
              {bot.status === "archived" ? null : (
                <Button variant="ghost" size="xs" onClick={props.onEdit}>
                  <T>Edit</T>
                </Button>
              )}
              {bot.status === "active" ? (
                <Button variant="ghost" size="xs" onClick={() => props.onStatus("paused")}>
                  <T>Pause</T>
                </Button>
              ) : bot.status === "paused" ? (
                <Button variant="ghost" size="xs" onClick={() => props.onStatus("active")}>
                  <T>Resume</T>
                </Button>
              ) : null}
              {bot.status === "archived" ? (
                <Button variant="ghost" size="xs" onClick={() => props.onStatus("active")}>
                  <T>Restore</T>
                </Button>
              ) : (
                <Button variant="ghost" size="xs" onClick={() => props.onStatus("archived")}>
                  <T>Archive</T>
                </Button>
              )}
            </>
          ) : null}
        </div>
      </div>
      {bot.status === "paused" && queued > 0 ? (
        <p className="mt-1 text-xs text-muted-foreground">
          <T>Paused: queued mentions wait here and start when the bot resumes.</T>
        </p>
      ) : null}
      {open ? (
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <BotRuns environmentId={props.environmentId} runs={props.runs} />
          <BotEvents events={props.events} />
        </div>
      ) : null}
    </li>
  );
}

function useTimestamp() {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (value: DateTime.Utc) => formatShortTimestamp(DateTime.formatIso(value), timestampFormat);
}

function BotRuns(props: {
  readonly environmentId: EnvironmentId;
  readonly runs: ReadonlyArray<ProjectBotRun>;
}) {
  const gt = useGT();
  const timestamp = useTimestamp();
  const label = (status: ProjectBotRun["status"]) => {
    switch (status) {
      case "queued":
        return gt({ context: "bot run status" })`queued`;
      case "running":
        return gt({ context: "bot run status" })`running`;
      case "completed":
        return gt({ context: "bot run status" })`completed`;
      case "failed":
        return gt({ context: "bot run status" })`failed`;
      case "cancelled":
        return gt({ context: "bot run status" })`cancelled`;
      case "interrupted":
        return gt({ context: "bot run status" })`interrupted`;
    }
  };
  return (
    <div>
      <h3 className="mb-1 text-xs font-medium text-muted-foreground">
        <T>Runs</T>
      </h3>
      {props.runs.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>No runs yet. Mention the bot on the board to start one.</T>
        </p>
      ) : (
        <ul className="flex flex-col gap-1 text-xs">
          {props.runs.slice(0, ACTIVITY_SHOWN).map((run) => (
            <li key={run.runId} className="flex flex-wrap items-baseline gap-1.5">
              <span className="font-medium">{label(run.status)}</span>
              <span className="text-muted-foreground">
                {gt`for ${run.invokedByName}`} · {timestamp(run.startedAt ?? run.queuedAt)}
              </span>
              {run.threadId === null ? null : (
                <Link
                  to="/$environmentId/$threadId"
                  params={buildThreadRouteParams(scopeThreadRef(props.environmentId, run.threadId))}
                  className="underline underline-offset-2 hover:text-foreground"
                >
                  <T>Open thread</T>
                </Link>
              )}
              {run.detail === null ? null : (
                <span className="w-full text-muted-foreground">{run.detail}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function BotEvents(props: { readonly events: ReadonlyArray<ProjectBotEvent> }) {
  const gt = useGT();
  const timestamp = useTimestamp();
  const label = (event: ProjectBotEvent) => {
    switch (event.kind) {
      case "created":
        return gt`${event.actorName} created ${event.botName}`;
      case "updated":
        return gt`${event.actorName} edited ${event.botName}`;
      case "paused":
        return gt`${event.actorName} paused ${event.botName}`;
      case "resumed":
        return gt`${event.actorName} resumed ${event.botName}`;
      case "archived":
        return gt`${event.actorName} archived ${event.botName}`;
      case "restored":
        return gt`${event.actorName} restored ${event.botName}`;
      case "invoked":
        return gt`${event.actorName} mentioned ${event.botName}`;
      case "run_started":
        return gt`${event.botName} started a run for ${event.actorName}`;
      case "run_ended":
        return gt`${event.botName} ended a run for ${event.actorName}`;
      case "notes_updated":
        return gt`${event.botName} rewrote its notes in a run for ${event.actorName}`;
    }
  };
  return (
    <div>
      <h3 className="mb-1 text-xs font-medium text-muted-foreground">
        <T>Events</T>
      </h3>
      <ul className="flex flex-col gap-1 text-xs">
        {props.events.slice(0, ACTIVITY_SHOWN).map((event) => (
          <li key={event.sequence}>
            {label(event)}
            <span className="text-muted-foreground"> · {timestamp(event.at)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Field(props: {
  readonly label: string;
  readonly hint?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label className="flex items-baseline justify-between">
        <span>{props.label}</span>
        {props.hint === undefined ? null : (
          <span className="text-xs font-normal text-muted-foreground">{props.hint}</span>
        )}
      </Label>
      {props.children}
    </div>
  );
}

function BotEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly bot: ProjectBot | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const settings = useEnvironmentSettings(props.environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(props.environmentId)) ??
    EMPTY_SERVER_PROVIDERS;
  const project =
    useProjects().find(
      (candidate) =>
        candidate.environmentId === props.environmentId && candidate.id === props.projectId,
    ) ?? null;
  const instanceEntries = providerInstanceEntriesFor(providers, settings, props.projectId);
  const create = useAtomCommand(projectBotsEnvironment.create, { reportFailure: false });
  const update = useAtomCommand(projectBotsEnvironment.update, { reportFailure: false });
  const { bot } = props;
  const [name, setName] = useState(bot?.name ?? "");
  const [instructions, setInstructions] = useState(bot?.instructions ?? "");
  const [notes, setNotes] = useState(bot?.notes ?? "");
  const [notesEdited, setNotesEdited] = useState(false);
  const [selection, setSelection] = useState<ModelSelection | null>(
    bot?.modelSelection ?? scheduledTaskDefaultModel(settings, project, instanceEntries),
  );
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>(
    bot?.runtimeMode ?? "approval-required",
  );
  const [servers, setServers] = useState<Readonly<Record<string, boolean>>>(
    bot?.toolOverrides.mcpServers ?? {},
  );
  const [credentials, setCredentials] = useState(bot?.credentialRefs.join(", ") ?? "");
  const [limit, setLimit] = useState(String(bot?.maxConcurrentRuns ?? 1));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const serverNames = [
    ...new Set([
      ...Object.keys(resolveProjectSettings(settings, props.projectId).settings.mcpServers ?? {}),
      ...Object.keys(servers),
    ]),
  ].toSorted();
  const credentialRefs = credentials
    .split(/[\s,]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const badCredential = credentialRefs.find((entry) => !CREDENTIAL_NAME.test(entry));
  const maxConcurrentRuns = Number(limit);
  const limitValid =
    Number.isInteger(maxConcurrentRuns) &&
    maxConcurrentRuns >= 1 &&
    maxConcurrentRuns <= PROJECT_BOT_MAX_CONCURRENT_RUNS;
  const valid =
    name.trim().length > 0 && selection !== null && badCredential === undefined && limitValid;
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    selection?.instanceId ?? null,
    selection?.model ?? null,
  );

  const save = async () => {
    if (!valid || saving || selection === null) return;
    setSaving(true);
    setError(null);
    const fields = {
      projectId: props.projectId,
      name: name.trim(),
      instructions,
      modelSelection: selection,
      runtimeMode,
      interactionMode: bot?.interactionMode ?? ("default" as const),
      toolOverrides: { ...bot?.toolOverrides, mcpServers: servers },
      credentialRefs,
      maxConcurrentRuns,
    };
    const result =
      bot === null
        ? await create({ environmentId: props.environmentId, input: fields })
        : await update({
            environmentId: props.environmentId,
            input: {
              ...fields,
              botId: bot.botId,
              // Only the notes the owner touched go back, so notes a run wrote meanwhile survive.
              ...(notesEdited ? { notes, notesVersion: bot.notesVersion } : {}),
            },
          });
    setSaving(false);
    if (result._tag === "Success") {
      props.onClose();
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setError(
      (isProjectBotError(failure) && failure.reason === "notes_conflict"
        ? errorDisplayMessage(failure, m)
        : thrownErrorMessage(failure)) ?? gt`Couldn't save the bot.`,
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) props.onClose();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{bot === null ? gt`New bot` : gt`Edit ${bot.name}`}</DialogTitle>
          <DialogDescription>
            <T>
              The bot runs as itself in this project, for whoever mentions it. A mention never gives
              it more access than that person has.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            <Field label={gt`Name`} hint={gt`Mention it as @${boardHandleBase(name || "bot")}`}>
              <Input
                value={name}
                maxLength={PROJECT_BOT_NAME_MAX_LENGTH}
                aria-label={gt`Name`}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field label={gt`Instructions`} hint={gt`Given to every run`}>
              <Textarea
                value={instructions}
                rows={4}
                aria-label={gt`Instructions`}
                onChange={(event) => setInstructions(event.target.value)}
              />
            </Field>
            {bot === null ? null : (
              <Field label={gt`Notes`} hint={gt`What the bot keeps across runs`}>
                <Textarea
                  value={notes}
                  rows={3}
                  aria-label={gt`Notes`}
                  onChange={(event) => {
                    setNotes(event.target.value);
                    setNotesEdited(true);
                  }}
                />
              </Field>
            )}
            <Field label={gt`Harness`}>
              {selection === null ? (
                <p className="text-xs text-muted-foreground">
                  <T>Set up a provider to give the bot a harness.</T>
                </p>
              ) : (
                <ProviderModelPicker
                  environmentId={props.environmentId}
                  activeInstanceId={selection.instanceId}
                  model={selection.model}
                  lockedProvider={null}
                  instanceEntries={instanceEntries}
                  modelOptionsByInstance={modelOptionsByInstance}
                  isComposerOwned={false}
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  onInstanceModelChange={(instanceId, model) =>
                    setSelection(createModelSelection(instanceId, model))
                  }
                />
              )}
            </Field>
            <Field label={gt`Permissions`}>
              <Select
                value={runtimeMode}
                onValueChange={(value) => {
                  if (value) setRuntimeMode(value);
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Permissions`}>
                  <SelectValue>{m(runtimeModeConfig[runtimeMode].label)}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {runtimeModeOptions.map((mode) => (
                    <SelectItem key={mode} value={mode}>
                      {m(runtimeModeConfig[mode].label)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </Field>
            <Field label={gt`Tools`} hint={gt`MCP servers the bot's runs may use`}>
              {serverNames.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>No MCP servers are set up on this environment.</T>
                </p>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {serverNames.map((server) => (
                    <li key={server}>
                      <label className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={servers[server] ?? false}
                          onCheckedChange={(checked) =>
                            setServers((current) => ({ ...current, [server]: checked === true }))
                          }
                        />
                        {server}
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </Field>
            <Field
              label={gt`Credentials`}
              hint={gt`Names of host environment variables, never values`}
            >
              <Input
                value={credentials}
                // oxlint-disable-next-line t3code/no-untranslated-copy -- example environment variable names stay as typed
                placeholder="GITHUB_TOKEN, LINEAR_TOKEN"
                aria-label={gt`Credentials`}
                aria-invalid={badCredential !== undefined}
                onChange={(event) => setCredentials(event.target.value)}
              />
              {badCredential === undefined ? (
                <p className="text-xs text-muted-foreground">
                  <T>
                    The host resolves them when a run's MCP servers start. A run can use only the
                    ones named here.
                  </T>
                </p>
              ) : (
                <p className="text-xs text-destructive">
                  <T>
                    <Var>{badCredential}</Var> is not a variable name. Use capital letters, digits
                    and underscores.
                  </T>
                </p>
              )}
            </Field>
            <Field label={gt`Runs at once`} hint={gt`More mentions wait in a queue`}>
              <Input
                type="number"
                min={1}
                max={PROJECT_BOT_MAX_CONCURRENT_RUNS}
                value={limit}
                aria-label={gt`Runs at once`}
                aria-invalid={!limitValid}
                onChange={(event) => setLimit(event.target.value)}
              />
            </Field>
            {error === null ? null : <p className="text-sm text-destructive">{error}</p>}
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" size="sm" />}>
            <T>Cancel</T>
          </DialogClose>
          <Button size="sm" disabled={!valid || saving} onClick={() => void save()}>
            {bot === null ? gt`Create bot` : gt`Save`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

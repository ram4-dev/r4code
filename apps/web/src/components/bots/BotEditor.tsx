import { errorDisplayMessage, thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type ModelSelection,
  PROJECT_BOT_MAX_CONCURRENT_RUNS,
  PROJECT_BOT_NAME_MAX_LENGTH,
  type ProjectBot,
  ProjectBotError,
  type ProjectId,
  type RuntimeMode,
  boardHandleBase,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages, Var } from "gt-react";
import { useState, type ReactNode } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useProjects } from "../../state/entities";
import { projectBotsEnvironment } from "../../state/projectBots";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { runtimeModeConfig, runtimeModeOptions } from "../chat/runtimeModeConfig";
import { scheduledTaskDefaultModel } from "../settings/scheduledTasksSettings.logic";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../settings/settingsLayout";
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

const CREDENTIAL_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const isProjectBotError = Schema.is(ProjectBotError);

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

export function BotEditor(props: {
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

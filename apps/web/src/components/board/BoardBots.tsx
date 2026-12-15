import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type EnvironmentId,
  type ProjectBot,
  type ProjectBotEvent,
  type ProjectBotRun,
  type ProjectBotStatus,
  type ProjectId,
  boardHandleBase,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { projectBotsEnvironment } from "../../state/projectBots";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatShortTimestamp } from "../../timestampFormat";
import { BotEditor } from "../bots/BotEditor";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

const ACTIVITY_SHOWN = 8;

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

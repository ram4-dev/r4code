import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type EnvironmentId,
  type ProjectBot,
  type ProjectBotRun,
  type ProjectBotStatus,
  type ProjectBotsSnapshot,
  type ProjectId,
  type ScopedProjectRef,
  boardHandleBase,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { T, useGT, Var } from "gt-react";
import { memo, useEffect, useState } from "react";

import { cn } from "~/lib/utils";
import { useClientSettings } from "../../hooks/useSettings";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { projectBotsEnvironment } from "../../state/projectBots";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatShortTimestamp } from "../../timestampFormat";
import { BotEditor } from "../bots/BotEditor";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import {
  rememberSidebarBotProject,
  sidebarBotProjectKey,
  useSidebarProjectHasBots,
} from "./sidebarBotsStore";

const SIDEBAR_BOT_RUNS_SHOWN = 5;

type SidebarProjectBotsProps =
  | {
      readonly variant: "folder";
      readonly environmentId: EnvironmentId;
      readonly projectId: ProjectId;
      readonly expanded: boolean;
    }
  | {
      readonly variant: "section";
      readonly environmentId: EnvironmentId;
      readonly projectId: ProjectId;
      readonly projectName: string;
      readonly expanded: boolean;
      readonly onToggle: () => void;
    };

export const SidebarProjectBots = memo(function SidebarProjectBots(props: SidebarProjectBotsProps) {
  const key = sidebarBotProjectKey(props.environmentId, props.projectId);
  const known = useSidebarProjectHasBots(key);
  const subscribed = props.expanded || known;
  const botsQuery = useEnvironmentQuery(
    subscribed
      ? projectBotsEnvironment.snapshot({
          environmentId: props.environmentId,
          input: { projectId: props.projectId },
        })
      : null,
  );
  const snapshot = botsQuery.data;
  const hasBots = snapshot !== null && snapshot.bots.length > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a project whose snapshot showed bots subscribed while its section is collapsed
  useEffect(() => {
    if (hasBots) rememberSidebarBotProject(key);
  }, [hasBots, key]);

  if (props.variant === "folder") {
    if (!props.expanded) return null;
    return (
      <li className="list-none">
        <SidebarProjectBotsBody
          variant="folder"
          environmentId={props.environmentId}
          projectId={props.projectId}
          snapshot={snapshot}
          error={botsQuery.error}
          refresh={botsQuery.refresh}
        />
      </li>
    );
  }

  const count =
    snapshot === null ? null : snapshot.bots.filter((bot) => bot.status !== "archived").length;
  return (
    <li className="list-none">
      <CollapsibleSectionHeader
        expanded={props.expanded}
        onClick={props.onToggle}
        accessory={
          count === null || count === 0 ? undefined : (
            <span className="font-normal tabular-nums">{count}</span>
          )
        }
      >
        {props.projectName}
      </CollapsibleSectionHeader>
      {props.expanded ? (
        <SidebarProjectBotsBody
          variant="section"
          environmentId={props.environmentId}
          projectId={props.projectId}
          snapshot={snapshot}
          error={botsQuery.error}
          refresh={botsQuery.refresh}
        />
      ) : null}
    </li>
  );
});

function SidebarProjectBotsBody(props: {
  readonly variant: "folder" | "section";
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly snapshot: ProjectBotsSnapshot | null;
  readonly error: string | null;
  readonly refresh: () => void;
}) {
  if (props.snapshot === null) {
    return (
      <div
        className={cn(
          "pb-1.5 text-xs",
          props.variant === "folder" ? "px-(--sidebar-row-content-inset)" : "px-2",
        )}
      >
        {props.error !== null ? (
          <div className="flex items-center gap-1.5">
            <p className="min-w-0 text-destructive">
              <T>
                Couldn't load the bots: <Var>{props.error}</Var>
              </T>
            </p>
            <Button variant="ghost" size="xs" onClick={props.refresh}>
              <T>Retry</T>
            </Button>
          </div>
        ) : (
          <p className="text-sidebar-muted-foreground">
            <T>Loading the bots…</T>
          </p>
        )}
      </div>
    );
  }
  return (
    <SidebarProjectBotsLoaded
      variant={props.variant}
      environmentId={props.environmentId}
      projectId={props.projectId}
      snapshot={props.snapshot}
    />
  );
}

function SidebarProjectBotsLoaded(props: {
  readonly variant: "folder" | "section";
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly snapshot: ProjectBotsSnapshot;
}) {
  const gt = useGT();
  const mayManage = useAtomValue(projectBotsEnvironment.create.permissionAtom(props.environmentId));
  const setStatus = useAtomCommand(projectBotsEnvironment.setStatus, { label: "bot status" });
  const [editing, setEditing] = useState<ProjectBot | "new" | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const bots = props.snapshot.bots;
  const archived = bots.filter((bot) => bot.status === "archived");
  const shown = bots.filter((bot) => (showArchived && mayManage) || bot.status !== "archived");
  const runsByBot = new Map<ProjectBot["botId"], ProjectBotRun[]>();
  for (const run of props.snapshot.runs) {
    const runs = runsByBot.get(run.botId);
    if (runs === undefined) runsByBot.set(run.botId, [run]);
    else runs.push(run);
  }
  const changeStatus = (bot: ProjectBot, status: ProjectBotStatus) =>
    void setStatus({
      environmentId: props.environmentId,
      input: { projectId: props.projectId, botId: bot.botId, status },
    });
  return (
    <div
      className={cn(
        "flex flex-col gap-1 pb-1.5 text-xs",
        props.variant === "folder" ? "px-(--sidebar-row-content-inset)" : "px-2",
      )}
    >
      {bots.length === 0 ? (
        <div className="flex flex-wrap items-center gap-2 text-sidebar-muted-foreground">
          <span>
            <T>No bots yet.</T>
          </span>
          {mayManage ? (
            <Button variant="outline" size="xs" onClick={() => setEditing("new")}>
              <T>New bot</T>
            </Button>
          ) : null}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-1">
            {props.variant === "folder" ? (
              <span className="me-auto text-2xs font-medium text-sidebar-muted-foreground">
                <T>Bots</T>
              </span>
            ) : null}
            <div
              className={cn(
                "flex flex-wrap items-center gap-1",
                props.variant === "section" && "ms-auto",
              )}
            >
              {mayManage && archived.length > 0 ? (
                <Button variant="ghost" size="xs" onClick={() => setShowArchived(!showArchived)}>
                  {showArchived ? gt`Hide archived` : gt`Show archived (${archived.length})`}
                </Button>
              ) : null}
              {mayManage ? (
                <Button variant="outline" size="xs" onClick={() => setEditing("new")}>
                  <T>New bot</T>
                </Button>
              ) : null}
            </div>
          </div>
          <ul className="flex flex-col gap-1">
            {shown.map((bot) => (
              <SidebarBotRow
                key={bot.botId}
                environmentId={props.environmentId}
                bot={bot}
                runs={runsByBot.get(bot.botId) ?? []}
                mayManage={mayManage}
                onEdit={() => setEditing(bot)}
                onStatus={(status) => changeStatus(bot, status)}
              />
            ))}
          </ul>
        </>
      )}
      {editing === null ? null : (
        <BotEditor
          environmentId={props.environmentId}
          projectId={props.projectId}
          bot={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

const SidebarBotRow = memo(function SidebarBotRow(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: ProjectBot;
  readonly runs: ReadonlyArray<ProjectBotRun>;
  readonly mayManage: boolean;
  readonly onEdit: () => void;
  readonly onStatus: (status: ProjectBotStatus) => void;
}) {
  const { bot } = props;
  const shownRuns = props.runs.slice(0, SIDEBAR_BOT_RUNS_SHOWN);
  return (
    <li className="rounded-md border border-sidebar-border/60 px-2 py-1.5 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="min-w-0 truncate font-medium text-sidebar-foreground">{bot.name}</span>
        <span className="text-sidebar-muted-foreground">@{boardHandleBase(bot.name)}</span>
        <BotStatusBadge status={bot.status} />
      </div>
      {shownRuns.length === 0 ? null : (
        <ul className="mt-1 flex flex-col gap-0.5 border-l border-sidebar-border/60 ps-2">
          {shownRuns.map((run) => (
            <SidebarBotRunRow key={run.runId} environmentId={props.environmentId} run={run} />
          ))}
        </ul>
      )}
      {props.mayManage ? (
        <div className="mt-1 flex flex-wrap items-center gap-1">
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
        </div>
      ) : null}
    </li>
  );
});

function BotStatusBadge(props: { readonly status: ProjectBot["status"] }) {
  const gt = useGT();
  if (props.status === "active") {
    return (
      <Badge variant="success" size="sm">
        {gt({ context: "bot status" })`Active`}
      </Badge>
    );
  }
  if (props.status === "paused") {
    return (
      <Badge variant="warning" size="sm">
        {gt({ context: "bot status" })`Paused`}
      </Badge>
    );
  }
  return (
    <Badge variant="secondary" size="sm">
      {gt({ context: "bot status" })`Archived`}
    </Badge>
  );
}

function useTimestamp() {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (value: DateTime.Utc) => formatShortTimestamp(DateTime.formatIso(value), timestampFormat);
}

const SidebarBotRunRow = memo(function SidebarBotRunRow(props: {
  readonly environmentId: EnvironmentId;
  readonly run: ProjectBotRun;
}) {
  const gt = useGT();
  const timestamp = useTimestamp();
  const { run } = props;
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
    <li className="flex flex-wrap items-baseline gap-1.5 text-2xs text-sidebar-muted-foreground">
      <span className="font-medium text-sidebar-foreground">{label(run.status)}</span>
      <span>
        {gt`for ${run.invokedByName}`} · {timestamp(run.startedAt ?? run.queuedAt)}
      </span>
      {run.threadId === null ? null : (
        <Link
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(scopeThreadRef(props.environmentId, run.threadId))}
          className="underline underline-offset-2 hover:text-sidebar-foreground"
        >
          <T>Open thread</T>
        </Link>
      )}
    </li>
  );
});

export const SidebarBotsPanel = memo(function SidebarBotsPanel(props: {
  readonly groups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly activeProjectRef: ScopedProjectRef | null;
}) {
  const gt = useGT();
  const [overrides, setOverrides] = useState<Readonly<Record<string, boolean>>>({});
  if (props.groups.length === 0) return null;
  const active = props.activeProjectRef;
  const toggle = (projectKey: string, expanded: boolean) =>
    setOverrides((current) => ({ ...current, [projectKey]: !expanded }));
  return (
    <section aria-label={gt`Bots`} className="flex flex-col gap-px px-0.5 pt-1 pb-1">
      <h2 className="px-2 text-xs font-medium text-sidebar-muted-foreground">
        <T>Bots</T>
      </h2>
      <ul className="flex flex-col gap-px">
        {props.groups.map((group) => {
          const isActive =
            active !== null &&
            ((group.environmentId === active.environmentId && group.id === active.projectId) ||
              group.memberProjectRefs.some(
                (ref) =>
                  ref.environmentId === active.environmentId && ref.projectId === active.projectId,
              ));
          const expanded = overrides[group.projectKey] ?? isActive;
          return (
            <SidebarProjectBots
              key={group.projectKey}
              variant="section"
              environmentId={group.environmentId}
              projectId={group.id}
              projectName={group.displayName}
              expanded={expanded}
              onToggle={() => toggle(group.projectKey, expanded)}
            />
          );
        })}
      </ul>
    </section>
  );
});

import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type BoardOutboxEntry,
  settleBoardOutbox,
  shouldRetryBoardPost,
} from "@t3tools/client-runtime/state/projectBoard";
import {
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type BoardDeliveryStatus,
  type BoardParticipant,
  type BoardPost,
  type EnvironmentId,
  type ProjectId,
  boardMentionQueryAt,
  resolveBoardMentions,
} from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import * as DateTime from "effect/DateTime";
import { T, useGT, Var } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent } from "react";

import { isElectron } from "~/env";
import { useClientSettings } from "../../hooks/useSettings";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useProjects } from "../../state/entities";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { projectBoardEnvironment } from "../../state/projectBoard";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { randomUUID } from "../../lib/utils";
import { formatShortTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { SidebarInset } from "../ui/sidebar";
import { Textarea } from "../ui/textarea";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { BoardBots } from "./BoardBots";

export interface BoardSearch {
  readonly env?: string | undefined;
  readonly project?: string | undefined;
}

const MENTION_SUGGESTIONS = 6;

export function BoardPage() {
  const search = useSearch({ from: "/_chat/board" });
  const navigate = useNavigate();
  const gt = useGT();
  const projects = useProjects();
  const project =
    projects.find(
      (candidate) => candidate.environmentId === search.env && candidate.id === search.project,
    ) ?? null;

  return (
    <SidebarInset
      {...workspaceAreaProps("board", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Board breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem current={project === null}>
              {project === null ? (
                <h1 className="truncate">
                  <T>Board</T>
                </h1>
              ) : (
                <button
                  type="button"
                  onClick={() => void navigate({ to: "/board", search: {} })}
                  className="inline-flex min-w-0 max-w-full cursor-pointer items-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <WorkspaceBreadcrumbText>
                    <T>Board</T>
                  </WorkspaceBreadcrumbText>
                </button>
              )}
            </WorkspaceBreadcrumbItem>
            {project === null ? null : (
              <>
                <WorkspaceBreadcrumbSeparator>
                  <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
                </WorkspaceBreadcrumbSeparator>
                <WorkspaceBreadcrumbItem current>
                  <h1 className="truncate">{project.title}</h1>
                </WorkspaceBreadcrumbItem>
              </>
            )}
          </WorkspaceBreadcrumb>
        </WorkspacePageHeader>
        {project === null ? (
          <ScrollArea className="min-h-0 flex-1">
            <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 p-5">
              <p className="text-sm text-muted-foreground">
                {projects.length === 0
                  ? gt`Add a project to start its board.`
                  : gt`Pick a project to open its board.`}
              </p>
              <ul className="flex flex-col gap-1">
                {projects.map((candidate) => (
                  <li key={`${candidate.environmentId}:${candidate.id}`}>
                    <Button
                      variant="ghost"
                      className="w-full justify-start"
                      onClick={() =>
                        void navigate({
                          to: "/board",
                          search: { env: candidate.environmentId, project: candidate.id },
                        })
                      }
                    >
                      {candidate.title}
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          </ScrollArea>
        ) : (
          <BoardFeedView
            key={`${project.environmentId}:${project.id}`}
            environmentId={project.environmentId}
            projectId={project.id}
          />
        )}
      </div>
    </SidebarInset>
  );
}

function BoardFeedView(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) {
  const gt = useGT();
  const target = { environmentId: props.environmentId, input: { projectId: props.projectId } };
  const feed = useEnvironmentQuery(projectBoardEnvironment.feed(target));
  const participantsQuery = useEnvironmentQuery(projectBoardEnvironment.participants(target));
  const participants = participantsQuery.data?.participants ?? [];
  const sessionMayPost = useAtomValue(
    projectBoardEnvironment.post.permissionAtom(props.environmentId),
  );
  const mayPost = sessionMayPost && participantsQuery.data?.mayPost !== false;
  const post = useAtomCommand(projectBoardEnvironment.post, { reportFailure: false });
  const readOlder = useAtomCommand(projectBoardEnvironment.readOlder, { reportFailure: false });
  const connected = useConnectedEnvironmentIds().includes(props.environmentId);
  const [loadedOlder, setOlder] = useState<{
    posts: ReadonlyArray<BoardPost>;
    hasOlder: boolean;
    /** The live feed's first post when these were loaded; a resubscribed feed starts elsewhere. */
    anchor: number | undefined;
  }>({ posts: [], hasOlder: true, anchor: undefined });
  const [outbox, setOutbox] = useState<ReadonlyArray<BoardOutboxEntry & { error?: string }>>([]);

  const livePosts = feed.data?.posts ?? [];
  const liveFirst = livePosts[0]?.sequence;
  const older =
    loadedOlder.anchor === liveFirst
      ? loadedOlder
      : { posts: [], hasOlder: true, anchor: liveFirst };
  const posts = [
    ...older.posts.filter((p) => !livePosts.some((l) => l.postId === p.postId)),
    ...livePosts,
  ];
  const hasOlder = older.posts.length === 0 ? (feed.data?.hasOlder ?? false) : older.hasOlder;
  const pending = settleBoardOutbox(outbox, livePosts);

  const send = async (entry: BoardOutboxEntry) => {
    const { state: _state, ...input } = entry;
    const result = await post({ environmentId: props.environmentId, input });
    if (result._tag === "Success") {
      setOutbox((current) => current.filter((item) => item.clientPostId !== entry.clientPostId));
      return;
    }
    const error = squashAtomCommandFailure(result);
    const retry = isAtomCommandOutcomeUnknown(result) || shouldRetryBoardPost(error);
    setOutbox((current) =>
      current.map((item) =>
        item.clientPostId === entry.clientPostId
          ? retry
            ? { ...item, state: "waiting" }
            : { ...item, state: "failed", error: thrownErrorMessage(error) ?? gt`Couldn't post.` }
          : item,
      ),
    );
  };

  const resendWaiting = useEffectEvent(() => {
    for (const entry of pending) if (entry.state === "waiting") void send(entry);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resends posts whose acknowledgement a dropped connection lost, once the environment reconnects
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- State changes only after each resend's response arrives.
    if (connected) resendWaiting();
  }, [connected]);

  const loadOlder = async () => {
    const first = posts[0];
    if (first === undefined) return;
    const result = await readOlder({
      environmentId: props.environmentId,
      input: { projectId: props.projectId, beforeSequence: first.sequence },
    });
    if (result._tag === "Success") {
      setOlder({
        posts: [...result.value.posts, ...older.posts],
        hasOlder: result.value.hasOlder,
        anchor: liveFirst,
      });
    }
  };

  const submit = (text: string) => {
    const entry: BoardOutboxEntry = {
      projectId: props.projectId,
      clientPostId: randomUUID(),
      text,
      mentions: [...resolveBoardMentions(text, participants)],
      state: "sending",
    };
    setOutbox((current) => [...current, entry]);
    void send(entry);
  };

  return (
    <>
      <BoardBots
        environmentId={props.environmentId}
        projectId={props.projectId}
        mayPost={mayPost}
      />
      {/* Reversed so the feed opens at the newest post and stays there as posts arrive. */}
      <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto overscroll-contain scrollbar-gutter-both">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-5" aria-live="polite">
          {hasOlder && posts.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              className="self-center"
              onClick={() => void loadOlder()}
            >
              <T>Load older posts</T>
            </Button>
          ) : null}
          {feed.error !== null && feed.data === null ? (
            <p className="text-sm text-destructive">
              <T>
                Couldn&apos;t load the board: <Var>{feed.error}</Var>
              </T>
            </p>
          ) : feed.data === null ? (
            <p className="text-sm text-muted-foreground">
              <T>Loading the board…</T>
            </p>
          ) : posts.length === 0 && pending.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {mayPost ? (
                <T>
                  Nothing here yet. Post to the people on this project, and mention an agent with @
                  to wake it.
                </T>
              ) : (
                <T>Nothing here yet. You can read this board but not post on it.</T>
              )}
            </p>
          ) : null}
          {posts.map((item) => (
            <BoardPostRow key={item.postId} post={item} />
          ))}
          {pending.map((entry) => (
            <div key={entry.clientPostId} className="rounded-md border border-dashed p-3 text-sm">
              <p className="whitespace-pre-wrap break-words text-muted-foreground">{entry.text}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {entry.state === "failed"
                  ? entry.error
                  : entry.state === "waiting"
                    ? gt`Waiting for the connection to send…`
                    : gt`Sending…`}
              </p>
            </div>
          ))}
          {!connected ? (
            <p className="text-xs text-muted-foreground">
              <T>Offline. New posts appear when the connection returns.</T>
            </p>
          ) : null}
        </div>
      </div>
      <BoardComposer participants={participants} disabled={!mayPost} onSubmit={submit} />
    </>
  );
}

function BoardPostRow(props: { readonly post: BoardPost }) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const statusLabel = (status: BoardDeliveryStatus) => {
    switch (status) {
      case "notified":
        return gt({ context: "board mention delivered to a person" })`notified`;
      case "pending":
        return gt({ context: "board mention waiting to wake an agent" })`waking`;
      case "woken":
        return gt({ context: "board mention woke an agent" })`woken`;
      case "held":
        return gt({ context: "board mention held by the agent reply limit" })`held: reply limit`;
      case "refused":
        return gt({ context: "board mention that could not wake an agent" })`not woken`;
      case "failed":
        return gt({ context: "board mention whose wake kept failing" })`couldn't wake`;
    }
  };
  const { post } = props;
  return (
    <article className="rounded-md border p-3 text-sm">
      <header className="flex items-baseline gap-2">
        <span className="font-medium">{post.authorName}</span>
        <time
          className="text-xs text-muted-foreground"
          dateTime={DateTime.formatIso(post.createdAt)}
        >
          {formatShortTimestamp(DateTime.formatIso(post.createdAt), timestampFormat)}
        </time>
      </header>
      <p className="mt-1 whitespace-pre-wrap break-words">{post.text}</p>
      {post.deliveries.length === 0 ? null : (
        <ul className="mt-2 flex flex-wrap gap-1.5" aria-label={gt`Who this post reached`}>
          {post.deliveries.map((delivery) => (
            <li
              key={delivery.recipient}
              className="rounded-sm bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
            >
              {gt`@${{ name: delivery.name }} · ${{ status: statusLabel(delivery.status) }}`}
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

function BoardComposer(props: {
  readonly participants: ReadonlyArray<BoardParticipant>;
  readonly disabled: boolean;
  readonly onSubmit: (text: string) => void;
}) {
  const gt = useGT();
  const [text, setText] = useState("");
  const [cursor, setCursor] = useState(0);
  const [highlighted, setHighlighted] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const mention = boardMentionQueryAt(text, cursor);
  const query = mention?.query.toLowerCase() ?? "";
  const suggestions =
    mention === undefined || dismissedAt === mention.start
      ? []
      : props.participants
          .filter(
            (participant) =>
              participant.handle.startsWith(query) ||
              participant.name.toLowerCase().includes(query),
          )
          .slice(0, MENTION_SUGGESTIONS);
  const active = Math.min(highlighted, Math.max(0, suggestions.length - 1));

  const pick = (participant: BoardParticipant) => {
    if (mention === undefined) return;
    const next = `${text.slice(0, mention.start)}@${participant.handle} ${text.slice(cursor)}`;
    const at = mention.start + participant.handle.length + 2;
    // Set the caret now, not after a frame, so keys typed right after the pick land after it.
    const input = inputRef.current;
    if (input !== null) {
      input.value = next;
      input.setSelectionRange(at, at);
    }
    setText(next);
    setCursor(at);
    setHighlighted(0);
  };

  const submit = () => {
    const trimmed = text.trim();
    if (trimmed.length === 0 || props.disabled) return;
    props.onSubmit(trimmed);
    setText("");
    setCursor(0);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestions.length > 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setHighlighted((active + step + suggestions.length) % suggestions.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const choice = suggestions[active];
        if (choice !== undefined) pick(choice);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setDismissedAt(mention?.start ?? null);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <div className="border-t bg-background p-3">
      <div className="relative mx-auto w-full max-w-3xl">
        {suggestions.length === 0 ? null : (
          <ul
            role="listbox"
            id="board-mention-suggestions"
            aria-label={gt`People and agents to mention`}
            className="absolute bottom-full mb-1 w-full overflow-hidden rounded-md border bg-popover text-sm shadow-md"
          >
            {suggestions.map((participant, index) => (
              <li
                key={participant.id}
                role="option"
                id={`board-mention-${index}`}
                aria-selected={index === active}
                className={`flex cursor-pointer items-baseline gap-2 px-2 py-1.5 ${
                  index === active ? "bg-accent text-accent-foreground" : ""
                }`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  pick(participant);
                }}
              >
                <span className="font-medium">@{participant.handle}</span>
                <span className="truncate text-muted-foreground">{participant.name}</span>
                <span className="ms-auto text-xs text-muted-foreground">
                  {participant.kind === "agent"
                    ? gt({ context: "board participant kind" })`agent`
                    : participant.kind === "bot"
                      ? gt({ context: "board participant kind" })`bot`
                      : gt({ context: "board participant kind" })`person`}
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-end gap-2">
          <Textarea
            ref={inputRef}
            value={text}
            disabled={props.disabled}
            rows={2}
            aria-label={gt`Post to the board`}
            aria-autocomplete="list"
            aria-controls={suggestions.length === 0 ? undefined : "board-mention-suggestions"}
            aria-activedescendant={suggestions.length === 0 ? undefined : `board-mention-${active}`}
            placeholder={
              props.disabled
                ? gt`You can read this board but not post on it.`
                : gt`Write a post. @ mentions a person or wakes an agent or bot.`
            }
            onChange={(event) => {
              setText(event.target.value);
              setCursor(event.target.selectionStart);
              setDismissedAt(null);
            }}
            onSelect={(event) => setCursor(event.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
          />
          <Button onClick={submit} disabled={props.disabled || text.trim().length === 0}>
            <T>Post</T>
          </Button>
        </div>
      </div>
    </div>
  );
}

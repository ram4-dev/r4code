import {
  type BoardPost,
  BoardParticipantsResult,
  BoardPostResult,
  BoardReadResult,
  resolveBoardMentions,
} from "@t3tools/contracts";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Argument, Command, Flag } from "effect/cli";

import { projectLocationFlags } from "./config.ts";
import {
  jsonFlag,
  printJson,
  readMessageArgument,
  reportThreadErrors,
  resolveProject,
  withThreadTools,
} from "./thread.ts";

const projectArgument = Argument.String("project").pipe(
  Argument.withDescription("Project id or a path inside the project, such as ."),
);

const postLine = (post: BoardPost) => {
  const reached = post.deliveries
    .map((delivery) => `${delivery.name} (${delivery.status})`)
    .join(", ");
  return `#${post.sequence}  ${DateTime.formatIso(post.createdAt)}  ${post.authorName}: ${post.text}${
    reached.length === 0 ? "" : `\n    → ${reached}`
  }`;
};

const boardReadCommand = Command.make("read", {
  ...projectLocationFlags,
  project: projectArgument,
  after: Flag.Int("after").pipe(
    Flag.withDescription("Only posts after this sequence, as printed by the last read."),
    Flag.optional,
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Read a project's board, oldest first."),
  Command.withHandler((flags) =>
    withThreadTools(
      { ...flags, clientLabel: "t3 board cli" },
      Effect.fn("cli.board.read")(function* (tools) {
        const project = yield* resolveProject(tools, flags.project);
        const after = Option.getOrUndefined(flags.after);
        const page = yield* tools.call(
          "t3_board_read",
          {
            projectId: project.id,
            ...(after === undefined ? {} : { afterSequence: Math.max(0, after) }),
          },
          BoardReadResult,
        );
        if (flags.json) return yield* printJson(page);
        for (const post of page.posts) yield* Console.log(postLine(post));
        yield* Console.error(`Cursor: ${page.cursor}`);
      }),
    ).pipe(reportThreadErrors),
  ),
);

const boardPostCommand = Command.make("post", {
  ...projectLocationFlags,
  project: projectArgument,
  message: Argument.String("message").pipe(
    Argument.withDescription(
      "The post, or - to read it from stdin. @handle mentions a participant.",
    ),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Post on a project's board. Mentioned people are notified and mentioned agents wake.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const text = yield* readMessageArgument(flags.message);
      yield* withThreadTools(
        { ...flags, clientLabel: "t3 board cli" },
        Effect.fn("cli.board.post")(function* (tools) {
          const project = yield* resolveProject(tools, flags.project);
          const { participants } = yield* tools.call(
            "t3_board_participants",
            { projectId: project.id },
            BoardParticipantsResult,
          );
          const { post } = yield* tools.call(
            "t3_board_post",
            { projectId: project.id, text, mentions: resolveBoardMentions(text, participants) },
            BoardPostResult,
          );
          yield* flags.json ? printJson(post) : Console.log(postLine(post));
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const boardParticipantsCommand = Command.make("participants", {
  ...projectLocationFlags,
  project: projectArgument,
  query: Argument.String("query").pipe(
    Argument.withDescription("Part of a handle or name."),
    Argument.optional,
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("List who can be mentioned on a project's board."),
  Command.withHandler((flags) =>
    withThreadTools(
      { ...flags, clientLabel: "t3 board cli" },
      Effect.fn("cli.board.participants")(function* (tools) {
        const project = yield* resolveProject(tools, flags.project);
        const query = Option.getOrUndefined(flags.query);
        const result = yield* tools.call(
          "t3_board_participants",
          { projectId: project.id, ...(query === undefined ? {} : { query }) },
          BoardParticipantsResult,
        );
        if (flags.json) return yield* printJson(result);
        for (const participant of result.participants) {
          yield* Console.log(
            `@${participant.handle}  ${participant.kind.padEnd(6)}  ${participant.name}  ${participant.id}`,
          );
        }
      }),
    ).pipe(reportThreadErrors),
  ),
);

export const boardCommand = Command.make("board").pipe(
  Command.withDescription("Read and post on a project's board, as the environment's owner."),
  Command.withSubcommands([boardReadCommand, boardPostCommand, boardParticipantsCommand]),
);

import {
  ReviewRecipeError,
  type ReviewRecipeApi,
} from "@t3tools/source-control-core/server/driver";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as GitHubAppAccess from "./GitHubAppAccess.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import * as GitHubRest from "./GitHubRest.ts";

const PAGE_SIZE = 100;
const MAX_PAGES = 10;
const MAX_DIFF_BYTES = 100_000;

const PullRequest = Schema.fromJsonString(
  Schema.Struct({
    title: Schema.String,
    body: Schema.NullOr(Schema.String),
    html_url: Schema.String,
    draft: Schema.optional(Schema.Boolean),
    user: Schema.NullOr(Schema.Struct({ login: Schema.String })),
    base: Schema.Struct({ ref: Schema.String }),
    head: Schema.Struct({ ref: Schema.String, sha: Schema.String }),
  }),
);
const Published = Schema.Struct({ body: Schema.NullOr(Schema.String), html_url: Schema.String });
const PublishedPage = Schema.fromJsonString(Schema.Array(Published));
const Created = Schema.fromJsonString(Schema.Struct({ html_url: Schema.String }));
const decodePullRequest = Schema.decodeEffect(PullRequest);
const decodePublishedPage = Schema.decodeEffect(PublishedPage);
const decodeCreated = Schema.decodeEffect(Created);

const retryable = (error: GitHubRequestPolicy.GitHubApiError): boolean => {
  switch (error._tag) {
    case "GitHubApiRequestError":
    case "GitHubApiRateLimitError":
    case "SourceControlRateLimitPausedError":
    // A missing or refused credential is fixed by signing in, not by a new push.
    case "GitHubApiAuthenticationError":
    case "GitHubAppSessionError":
    case "GitHubCliMissingError":
    case "GitHubNotSignedInError":
    case "GitHubHostDisabledError":
    case "GitHubCliFailedError":
    case "GitHubCliTimeoutError":
    case "SettingsSecretUnresolvedError":
      return true;
    case "GitHubApiResponseError":
      return error.status >= 500 || error.status === 429;
    default:
      return false;
  }
};

const fail =
  (what: string) =>
  (error: GitHubRequestPolicy.GitHubApiError | Schema.SchemaError): ReviewRecipeError =>
    new ReviewRecipeError({
      message: `${what}: ${error.message}`,
      retryable: error._tag === "SchemaError" ? false : retryable(error),
    });

const repositoryPath = (repository: string) =>
  repository
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");

/** Publishes as the credential that reaches the repository: the app's where it is installed. */
export const make = Effect.gen(function* () {
  const api = yield* GitHubRest.GitHubRest;
  const appAccess = yield* GitHubAppAccess.GitHubAppAccess;

  const call = Effect.fn("GitHubReviewRecipes.call")(function* (input: {
    readonly host: string;
    readonly repository: string;
    readonly operation: string;
    readonly path: string;
    readonly method?: "GET" | "POST";
    readonly body?: unknown;
    readonly accept?: string;
    readonly maxResponseBytes?: number;
  }) {
    const { token, fingerprint } = yield* appAccess.credentialFor(input.host, input.repository);
    return yield* api
      .rest({
        host: input.host,
        operation: input.operation,
        path: input.path,
        allowReserve: true,
        ...(input.method === undefined ? {} : { method: input.method }),
        ...(input.body === undefined ? {} : { body: input.body }),
        ...(input.accept === undefined ? {} : { accept: input.accept }),
        ...(input.maxResponseBytes === undefined
          ? {}
          : { maxResponseBytes: input.maxResponseBytes }),
      })
      .pipe(
        Effect.provideService(GitHubRequestPolicy.PinnedGitHubCredential, {
          host: input.host,
          token,
          credentialFingerprint: fingerprint,
        }),
      );
  });

  const findMarked = Effect.fn("GitHubReviewRecipes.findMarked")(function* (input: {
    readonly host: string;
    readonly repository: string;
    readonly operation: string;
    readonly path: (page: number) => string;
    readonly marker: string;
  }) {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const response = yield* call({ ...input, path: input.path(page) });
      const entries = yield* decodePublishedPage(response.body);
      const found = entries.find((entry) => entry.body?.includes(input.marker) === true);
      if (found !== undefined) return { url: found.html_url };
      if (entries.length < PAGE_SIZE) return null;
    }
    // Past the pages read, a repeated write is safer to refuse than to risk, and asking again
    // finds no fewer entries.
    return yield* new GitHubRequestPolicy.GitHubApiResponseError({
      host: input.host,
      operation: input.operation,
      status: 422,
      githubErrors: ["Too many entries to look through for an earlier attempt."],
    });
  });

  return {
    readPullRequest: Effect.fn("GitHubReviewRecipes.readPullRequest")(
      function* (input) {
        const path = `repos/${repositoryPath(input.repository)}/pulls/${input.number}`;
        const target = { host: input.host, repository: input.repository };
        const detail = yield* decodePullRequest(
          (yield* call({ ...target, operation: "reviewRecipePullRequest", path })).body,
        );
        const diff = yield* call({
          ...target,
          operation: "reviewRecipeDiff",
          path,
          accept: "application/vnd.github.diff",
          maxResponseBytes: MAX_DIFF_BYTES,
        }).pipe(
          Effect.map((response) => ({ body: response.body, truncated: response.truncated })),
          // GitHub refuses a diff past its own file and line limits instead of cutting it short.
          Effect.catchIf(
            (error) => error._tag === "GitHubApiResponseError" && error.status === 406,
            () => Effect.succeed({ body: "", truncated: true }),
          ),
        );
        return {
          title: detail.title,
          body: detail.body ?? "",
          author: detail.user?.login ?? "",
          url: detail.html_url,
          baseRef: detail.base.ref,
          headRef: detail.head.ref,
          headSha: detail.head.sha,
          draft: detail.draft === true,
          diff: diff.body,
          diffTruncated: diff.truncated,
        };
      },
      Effect.mapError(fail("Could not read the pull request")),
    ),
    findReview: Effect.fn("GitHubReviewRecipes.findReview")(
      function* (input) {
        return yield* findMarked({
          ...input,
          operation: "reviewRecipeFindReview",
          path: (page) =>
            `repos/${repositoryPath(input.repository)}/pulls/${input.number}/reviews?per_page=${PAGE_SIZE}&page=${page}`,
        });
      },
      Effect.mapError(fail("Could not look for an earlier review")),
    ),
    createReview: Effect.fn("GitHubReviewRecipes.createReview")(
      function* (input) {
        const response = yield* call({
          ...input,
          operation: "reviewRecipeCreateReview",
          method: "POST",
          path: `repos/${repositoryPath(input.repository)}/pulls/${input.number}/reviews`,
          body: { commit_id: input.commitId, body: input.body, event: "COMMENT" },
        });
        return { url: (yield* decodeCreated(response.body)).html_url };
      },
      Effect.mapError(fail("Could not publish the review")),
    ),
    findIssue: Effect.fn("GitHubReviewRecipes.findIssue")(
      function* (input) {
        return yield* findMarked({
          ...input,
          operation: "reviewRecipeFindIssue",
          path: (page) =>
            `repos/${repositoryPath(input.repository)}/issues?state=all&since=${encodeURIComponent(input.since)}&per_page=${PAGE_SIZE}&page=${page}`,
        });
      },
      Effect.mapError(fail("Could not look for an earlier issue")),
    ),
    createIssue: Effect.fn("GitHubReviewRecipes.createIssue")(
      function* (input) {
        const response = yield* call({
          ...input,
          operation: "reviewRecipeCreateIssue",
          method: "POST",
          path: `repos/${repositoryPath(input.repository)}/issues`,
          body: { title: input.title, body: input.body },
        });
        return { url: (yield* decodeCreated(response.body)).html_url };
      },
      Effect.mapError(fail("Could not open the issue")),
    ),
  } satisfies ReviewRecipeApi;
});

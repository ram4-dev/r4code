import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

import * as GitHubAppAccess from "./GitHubAppAccess.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import * as GitHubRest from "./GitHubRest.ts";
import * as GitHubReviewRecipes from "./GitHubReviewRecipes.ts";

const MARKER = "<!-- r4code:review:abc -->";
const review = (id: number, body: string) => ({
  id,
  user: { login: "r4code-bot" },
  body,
  state: "COMMENTED",
  html_url: `https://github.com/acme/widgets/pull/12#pullrequestreview-${id}`,
  commit_id: "6dcb09b5b57875f334f61aebed695e2e4193db5e",
});
const ok = (body: unknown) => ({
  status: 200,
  headers: {},
  body: JSON.stringify(body),
  truncated: false,
  invalidUtf8: false,
});

it.effect(
  "finds a marked review past the first page, reads a huge diff, and classifies refusals",
  () => {
    const calls: Array<string> = [];
    const pages: Record<string, unknown> = {
      "repos/acme/widgets/pulls/12/reviews?per_page=100&page=1": Array.from(
        { length: 100 },
        (_, i) => review(i, "Earlier review"),
      ),
      "repos/acme/widgets/pulls/12/reviews?per_page=100&page=2": [review(101, `LGTM\n\n${MARKER}`)],
      "repos/acme/widgets/pulls/12": {
        title: "Cache lookups",
        body: null,
        html_url: "https://github.com/acme/widgets/pull/12",
        user: { login: "octocat" },
        base: { ref: "main" },
        head: { ref: "cache", sha: "6dcb09b5b57875f334f61aebed695e2e4193db5e" },
      },
    };
    const layer = Layer.mergeAll(
      Layer.mock(GitHubRest.GitHubRest)({
        rest: (input) =>
          Effect.gen(function* () {
            const pinned = yield* GitHubRequestPolicy.PinnedGitHubCredential;
            calls.push(`${input.method ?? "GET"} ${input.path} ${pinned?.credentialFingerprint}`);
            // GitHub refuses a diff past its file and line limits.
            if (input.accept === "application/vnd.github.diff") {
              return yield* new GitHubRequestPolicy.GitHubApiResponseError({
                host: input.host,
                operation: input.operation,
                status: 406,
              });
            }
            if (input.method === "POST") {
              const status = (input.body as { body: string }).body === "flaky" ? 502 : 422;
              return yield* new GitHubRequestPolicy.GitHubApiResponseError({
                host: input.host,
                operation: input.operation,
                status,
              });
            }
            return ok(pages[input.path] ?? []);
          }),
      }),
      Layer.mock(GitHubAppAccess.GitHubAppAccess)({
        credentialFor: () =>
          Effect.succeed({ token: Redacted.make("t"), fingerprint: "repo-cred" }),
      }),
    );
    return Effect.gen(function* () {
      const api = yield* GitHubReviewRecipes.make;
      const target = { host: "github.com", repository: "acme/widgets", number: 12 };
      const found = yield* api.findReview({ ...target, marker: MARKER });
      assert.equal(found?.url, "https://github.com/acme/widgets/pull/12#pullrequestreview-101");
      assert.isNull(yield* api.findReview({ ...target, marker: "<!-- r4code:review:other -->" }));
      const read = yield* api.readPullRequest(target);
      assert.deepEqual([read.title, read.diff, read.diffTruncated], ["Cache lookups", "", true]);
      const commitId = "6dcb09b5b57875f334f61aebed695e2e4193db5e";
      const flaky = yield* api
        .createReview({ ...target, commitId, body: "flaky" })
        .pipe(Effect.flip);
      const refused = yield* api.createReview({ ...target, commitId, body: "x" }).pipe(Effect.flip);
      assert.deepEqual([flaky.retryable, refused.retryable], [true, false]);
      assert.isTrue(calls.every((call) => call.endsWith(" repo-cred")));
      assert.include(calls, "POST repos/acme/widgets/pulls/12/reviews repo-cred");
    }).pipe(Effect.provide(layer));
  },
);

it.effect("leaves a version for a retry while the server has no GitHub credential", () =>
  Effect.gen(function* () {
    const api = yield* GitHubReviewRecipes.make;
    const target = { host: "github.com", repository: "acme/widgets", number: 12 };
    const signedOut = yield* api.readPullRequest(target).pipe(Effect.flip);
    const unpublished = yield* api
      .createReview({ ...target, commitId: "6dcb09b5b57875f334f61aebed695e2e4193db5e", body: "x" })
      .pipe(Effect.flip);
    assert.deepEqual([signedOut.retryable, unpublished.retryable], [true, true]);
    assert.include(signedOut.message, "gh auth login");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(GitHubRest.GitHubRest)({}),
        Layer.mock(GitHubAppAccess.GitHubAppAccess)({
          credentialFor: (host) =>
            Effect.fail(new GitHubCredentials.GitHubNotSignedInError({ host })),
        }),
      ),
    ),
  ),
);

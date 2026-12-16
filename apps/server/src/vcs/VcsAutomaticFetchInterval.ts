import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as RehearsalPolicy from "../rehearsal/RehearsalPolicy.ts";
import * as Layer from "effect/Layer";
import { DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL } from "@t3tools/contracts";
import { resolveServerBackgroundActivitySettings } from "@t3tools/shared/backgroundActivitySettings";

import * as ServerSettings from "../serverSettings.ts";

export class VcsAutomaticFetchInterval extends Context.Reference<Effect.Effect<Duration.Duration>>(
  "t3/vcs/VcsAutomaticFetchInterval",
  { defaultValue: () => Effect.succeed(DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL) },
) {}

export const layer = Layer.effect(
  VcsAutomaticFetchInterval,
  Effect.gen(function* () {
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    return Effect.gen(function* () {
      if (yield* RehearsalPolicy.isRehearsalActive) return Duration.zero;
      const settings = yield* serverSettings.getSettings.pipe(
        Effect.orElseSucceed(() => undefined),
      );
      return settings === undefined
        ? DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL
        : resolveServerBackgroundActivitySettings(settings).automaticGitFetchInterval;
    });
  }),
);

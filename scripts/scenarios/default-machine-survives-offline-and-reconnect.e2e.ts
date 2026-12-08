import { expect } from "e2e";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";

import { SECOND_HOME, startSecondServer } from "./second-server.ts";
import { makeState, runPromise, test, WEB } from "./t3.ts";

const REPOSITORY = {
  ".git/config": '[remote "origin"]\n\turl = https://github.com/scenario/demo.git\n',
};

const now = () => runPromise(Clock.currentTimeMillis);

const hostAnswers = (host: string) =>
  runPromise(
    HttpClient.get(`${host}/.well-known/t3/environment`).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.retry(Schedule.spaced("50 millis")),
      Effect.asVoid,
      Effect.provide(FetchHttpClient.layer),
    ),
  );

test(
  "A project's default machine stays chosen while it is offline and again after it restarts",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await t3.project("demo", REPOSITORY);
    const second = makeState(SECOND_HOME);
    let server = startSecondServer(app.baseUrl ?? "", { label: "Studio" });
    try {
      const { host, token } = await server.ready;
      await second.state.project("demo", REPOSITORY);

      await t3.open("/settings/connections");
      await screen.getByRole("button", "Add environment").tap();
      const dialog = screen.getByRole("dialog");
      await dialog.getByPlaceholder("backend.example.com").fill(host);
      await dialog.getByPlaceholder("PAIRCODE").fill(token);
      await dialog.getByRole("button", "Add environment").tap();
      await screen.getByRole("dialog", { name: "Backend added" }).waitFor();

      const openProjectSettings = async () => {
        await app.open("/settings/projects");
        await screen.getByRole("button", /^Project scope:/).tap();
        await screen.getByRole("menuitemradio", /^scenario\/demo/).tap();
      };
      await openProjectSettings();
      await screen.getByRole("combobox", "Default machine").tap();
      await screen.getByRole("option", "Studio", { exact: true }).tap();
      await screen.getByText("Studio is connected and hosts new threads.").waitFor();
      await app.screenshot("default-machine-connected");

      await browser.reload();
      await screen.getByText("Studio is connected and hosts new threads.").waitFor();

      await app.open("/");
      await screen.getByRole("combobox", "Run on").getByText("Studio", { exact: true }).waitFor();
      await app.screenshot("new-draft-on-default-machine");

      await openProjectSettings();
      await screen.getByText("Studio is connected and hosts new threads.").waitFor();

      const stoppedAt = await now();
      await server.stop();
      await screen.getByText(/^Studio is offline\./).waitFor();
      const offlineMs = (await now()) - stoppedAt;
      await expect(screen.getByRole("combobox", "Default machine")).toContainText("Studio");
      await app.screenshot("default-machine-offline");

      const restartedAt = await now();
      server = startSecondServer(app.baseUrl ?? "", {
        label: "Studio",
        port: Number(new URL(host).port),
        restart: true,
      });
      await server.ready;
      await hostAnswers(host);
      const hostUpMs = (await now()) - restartedAt;
      await screen.getByText("Studio is connected and hosts new threads.").waitFor();
      const reconnectMs = (await now()) - restartedAt;
      await expect(screen.getByRole("combobox", "Default machine")).toContainText("Studio");
      await app.screenshot("default-machine-reconnected");
      await runPromise(
        Effect.log(
          `default-machine timings: offline shown ${offlineMs} ms after stop; host answering ${hostUpMs} ms and connected again ${reconnectMs} ms after restart (${reconnectMs - hostUpMs} ms from host up to current state)`,
        ),
      );

      await screen.getByRole("button", "Remove the default machine").tap();
      await screen
        .getByText(/^New threads for this project start on the machine you pick/)
        .waitFor();
    } finally {
      await server.stop();
    }
  },
);

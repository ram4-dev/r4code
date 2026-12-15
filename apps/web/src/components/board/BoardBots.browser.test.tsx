import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

const queryState = vi.hoisted(() => ({
  data: null as { bots: unknown[]; runs: unknown[]; events: unknown[] } | null,
  error: null as string | null,
  refresh: vi.fn(),
}));

const permissionState = vi.hoisted(() => ({
  mayManage: true,
  mayPost: true,
}));

vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({
    data: queryState.data,
    dataUpdatedAt: 0,
    error: queryState.error,
    failure: null,
    isPending: false,
    isSuccess: queryState.data !== null,
    refresh: queryState.refresh,
  }),
}));
vi.mock("../../state/projectBots", () => ({
  projectBotsEnvironment: {
    snapshot: vi.fn(() => "snapshot-atom"),
    create: { permissionAtom: vi.fn(() => "permission-atom") },
    setStatus: {},
  },
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => permissionState.mayManage,
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => vi.fn(),
}));

import { render } from "../../../test/render";
import { BoardBots } from "./BoardBots";

function boardBots(mayPost = true) {
  return (
    <BoardBots
      environmentId={EnvironmentId.make("local")}
      projectId={ProjectId.make("project")}
      mayPost={mayPost}
    />
  );
}

function setup(state: {
  data: typeof queryState.data;
  error: string | null;
  mayManage?: boolean;
  mayPost?: boolean;
}) {
  queryState.data = state.data;
  queryState.error = state.error;
  queryState.refresh.mockClear();
  permissionState.mayManage = state.mayManage ?? true;
  permissionState.mayPost = state.mayPost ?? true;
}

it("shows a loading state while the bots snapshot is null", async () => {
  setup({ data: null, error: null });
  await using screen = await render(boardBots());
  await expect.element(screen.getByRole("heading", { name: "Bots" })).toBeVisible();
  await expect.element(screen.getByText("Loading the bots…")).toBeVisible();
});

it("shows a visible error with retry when the bots snapshot failed", async () => {
  setup({ data: null, error: "offline" });
  await using screen = await render(boardBots());
  await expect.element(screen.getByRole("heading", { name: "Bots" })).toBeVisible();
  await expect.element(screen.getByText(/Couldn't load the bots: offline/)).toBeVisible();
  const retry = screen.getByRole("button", { name: "Retry" });
  await expect.element(retry).toBeVisible();
  await retry.click();
  expect(queryState.refresh).toHaveBeenCalledOnce();
});

it("explains how to create and mention a bot when the project has none", async () => {
  setup({ data: { bots: [], runs: [], events: [] }, error: null });
  await using screen = await render(boardBots());
  await expect.element(screen.getByRole("heading", { name: "Bots" })).toBeVisible();
  await expect.element(screen.getByText(/Choose New bot/)).toBeVisible();
  await expect.element(screen.getByText(/@name/)).toBeVisible();
});

it("tells an editor that the owner creates bots when the project has none", async () => {
  setup({ data: { bots: [], runs: [], events: [] }, error: null, mayManage: false, mayPost: true });
  await using screen = await render(boardBots(true));
  await expect.element(screen.getByRole("heading", { name: "Bots" })).toBeVisible();
  await expect
    .element(
      screen.getByText(/Once one exists, mention it on the board with @name and it runs for you\./),
    )
    .toBeVisible();
  await expect.element(screen.getByText(/Choose New bot/)).not.toBeInTheDocument();
  await expect.element(screen.getByText(/an editor can mention/)).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "New bot" })).not.toBeInTheDocument();
});

it("tells a viewer that an editor mentions bots when the project has none", async () => {
  setup({
    data: { bots: [], runs: [], events: [] },
    error: null,
    mayManage: false,
    mayPost: false,
  });
  await using screen = await render(boardBots(false));
  await expect.element(screen.getByRole("heading", { name: "Bots" })).toBeVisible();
  await expect
    .element(screen.getByText(/an editor can mention it on the board with @name to run it\./))
    .toBeVisible();
  await expect.element(screen.getByText(/Choose New bot/)).not.toBeInTheDocument();
  await expect
    .element(
      screen.getByText(/Once one exists, mention it on the board with @name and it runs for you\./),
    )
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "New bot" })).not.toBeInTheDocument();
});

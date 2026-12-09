import { createFileRoute } from "@tanstack/react-router";

import { BoardPage, type BoardSearch } from "../components/board/BoardPage";

const idParam = (value: unknown) =>
  typeof value === "string" && value.trim() && value.length <= 200 ? value : undefined;

export const Route = createFileRoute("/_chat/board")({
  validateSearch: (raw: Record<string, unknown>): BoardSearch => ({
    env: idParam(raw.env),
    project: idParam(raw.project),
  }),
  component: BoardPage,
});

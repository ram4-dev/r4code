import { describe, expect, it } from "@effect/vitest";

import {
  boardHandleBase,
  boardMentionQueryAt,
  type BoardParticipantId,
  resolveBoardMentions,
} from "./projectBoard.ts";

const participants = [
  { id: "owner" as BoardParticipantId, handle: "owner" },
  { id: "member:ana" as BoardParticipantId, handle: "ana" },
  { id: "thread:t1" as BoardParticipantId, handle: "review-the-login-fix" },
];

describe("board mentions", () => {
  it("resolves each mentioned handle once, in order, ignoring emails and unknown handles", () => {
    expect(
      resolveBoardMentions(
        "@review-the-login-fix, can you check? cc @ana. Mail ana@example.com, ping @bob and @Ana",
        participants,
      ),
    ).toEqual(["thread:t1", "member:ana"]);
  });

  it("finds the handle being typed at the cursor, but not inside a word", () => {
    expect(boardMentionQueryAt("hi @rev", 7)).toEqual({ start: 3, query: "rev" });
    expect(boardMentionQueryAt("@", 1)).toEqual({ start: 0, query: "" });
    expect(boardMentionQueryAt("ana@exa", 7)).toBeUndefined();
  });

  it("makes handles from names", () => {
    expect(boardHandleBase("Revisión del Login!")).toBe("revision-del-login");
    expect(boardHandleBase("🙂")).toBe("agent");
  });
});

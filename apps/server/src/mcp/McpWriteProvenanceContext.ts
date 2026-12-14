import { UNATTRIBUTABLE_MEMBER_ID } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

/** `None` is the owner, `Some(memberId)` that member, and `Some(UNATTRIBUTABLE_MEMBER_ID)` unattributable. */
export type McpWriteStamp = Option.Option<string>;

/**
 * The member an MCP write acts for. A write that never passed the dispatch edge defaults to
 * unattributable, never to the owner.
 */
export const McpWriteProvenance = Context.Reference<McpWriteStamp>("t3/mcp/McpWriteProvenance", {
  defaultValue: () => Option.some(UNATTRIBUTABLE_MEMBER_ID),
});

/** Present only inside a stamped MCP write dispatch; absent makes the dispatch edge bypassable. */
export const McpWriteDispatch = Context.Reference<McpWriteStamp | undefined>(
  "t3/mcp/McpWriteDispatch",
  { defaultValue: () => undefined },
);

export const requestedByMemberIdOf = (provenance: McpWriteStamp): string | undefined =>
  Option.getOrUndefined(provenance);

/**
 * What an MCP-originated write should stamp. The dispatch edge overrides whatever a handler
 * passed; outside the edge (scheduled work, workflow steps, tests) the server-side value is kept.
 */
export const requestedByMemberIdForWrite = Effect.fn("McpWriteProvenance.forWrite")(function* (
  creationSource: string,
  fallback: string | undefined,
) {
  if (creationSource !== "mcp") return fallback;
  const dispatched = yield* McpWriteDispatch;
  return dispatched === undefined ? fallback : Option.getOrUndefined(dispatched);
});

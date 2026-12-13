import type { NotchDecision } from "./notchDecisions.logic";
import type { NotchInteraction, NotchView } from "./notchChannel";

export interface NotchViewInput {
  readonly decisions: ReadonlyArray<NotchDecision>;
  readonly current: NotchDecision | null;
  readonly locked: boolean;
  readonly expanded: boolean;
  readonly pending: string | null;
  readonly problem: string | null;
  readonly menuBarHeight: number | null;
}

/** What the notch window draws, already decided by the main window. */
export function notchView(input: NotchViewInput): NotchView {
  const { current, decisions, locked } = input;
  const at = current === null ? -1 : decisions.indexOf(current);
  return {
    expanded: input.expanded,
    locked,
    count: decisions.length,
    decision:
      current === null
        ? null
        : {
            key: current.key,
            title: locked ? null : current.title,
            position: at === -1 ? 0 : at + 1,
            total: decisions.length,
            choices: locked ? [] : (current.answer?.choices ?? []),
            canOpenThread: !locked && current.threadId !== null,
          },
    pending: input.pending,
    problem: input.problem,
    menuBarHeight: input.menuBarHeight,
  };
}

/** The next open decision after `key`; nothing at the end instead of wrapping around. */
export function nextNotchKey(
  decisions: ReadonlyArray<NotchDecision>,
  key: string | null,
): string | null {
  if (key === null) return decisions[0]?.key ?? null;
  const at = decisions.findIndex((decision) => decision.key === key);
  if (at === -1) return decisions[0]?.key ?? null;
  return decisions[at + 1]?.key ?? null;
}

/** The decision an interaction applies to, when it applies to one. */
export function notchInteractionTarget(
  decisions: ReadonlyArray<NotchDecision>,
  interaction: NotchInteraction,
): NotchDecision | null {
  switch (interaction.type) {
    case "answer":
    case "open-thread":
      return decisions.find((decision) => decision.key === interaction.key) ?? null;
    case "expand":
    case "collapse":
      return null;
  }
}

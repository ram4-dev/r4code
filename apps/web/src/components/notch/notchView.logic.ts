import type { NotchDecision } from "./notchDecisions.logic";
import type { NotchDecisionView, NotchInteraction, NotchView } from "./notchChannel";

export interface NotchViewInput {
  readonly decisions: ReadonlyArray<NotchDecision>;
  readonly current: NotchDecision | null;
  readonly locked: boolean;
  readonly expanded: boolean;
  readonly pending: string | null;
  readonly problem: string | null;
  readonly menuBarHeight: number | null;
  readonly topBand?: NotchView["topBand"];
  readonly accessibility?: NotchView["accessibility"];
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
            canNext: !locked && decisions.length > 1,
          },
    pending: input.pending,
    problem: input.problem,
    menuBarHeight: input.menuBarHeight,
    ...(input.topBand === undefined ? {} : { topBand: input.topBand }),
    ...(input.accessibility === undefined ? {} : { accessibility: input.accessibility }),
  };
}

/** The same decision with everything a locked screen must not show removed. */
export function redactNotchDecision(decision: NotchDecisionView): NotchDecisionView {
  return { ...decision, title: null, choices: [], canOpenThread: false, canNext: false };
}

/**
 * The next open decision after `key`: the first one when `key` is last or is not open at all, and
 * null only when there is nothing open to advance to.
 */
export function nextNotchKey(
  decisions: ReadonlyArray<NotchDecision>,
  key: string | null,
): string | null {
  const first = decisions[0]?.key ?? null;
  if (first === null) return null;
  if (key === null) return first;
  const at = decisions.findIndex((decision) => decision.key === key);
  if (at === -1) return first;
  return decisions[at + 1]?.key ?? first;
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
    case "next":
      return null;
  }
}

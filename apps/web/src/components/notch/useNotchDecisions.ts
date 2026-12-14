import { useAtomValue } from "@effect/atom-react";
import { readWorkflowQuestion } from "@t3tools/client-runtime/workflows";
import { Atom } from "effect/reactivity";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { useQuietThreadShells } from "../../state/entities";
import { environmentSummaries } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { workflowInboxThreadRows } from "../workflows/workflowInbox.logic";
import {
  notchDecisionSourceFromQuestion,
  notchDecisionSourceFromThread,
  notchTimestampMs,
  visibleNotchDecisions,
  type NotchDecision,
  type NotchDecisionSource,
} from "./notchDecisions.logic";

/** `workflowsLiveAcross` keyed by no environments: what the panel reads before any environment connects. */
type WorkflowsLiveAcrossAtom = ReturnType<typeof serverEnvironment.workflowsLiveAcross>;

const NO_ENVIRONMENTS_LIVE_ACROSS: WorkflowsLiveAcrossAtom = Atom.make<
  Atom.Type<WorkflowsLiveAcrossAtom>
>([]);

/**
 * The decisions waiting for an answer across every connected environment, newest first, with the
 * minute the caller filters and previews them against. The decisions expire and the panel hides
 * behind "Silent", so both the panel and the coordinator read the same list.
 */
export function useNotchDecisions(): {
  readonly decisions: ReadonlyArray<NotchDecision>;
  readonly now: number;
} {
  const settings = useClientSettings((current) => ({
    enabled: current.notchDecisionsEnabled,
    expiryMinutes: current.notchDecisionExpiryMinutes,
  }));
  const environmentIds = useAtomValue(environmentSummaries.environmentIdsAtom);
  const across = useAtomValue(
    environmentIds.length === 0
      ? NO_ENVIRONMENTS_LIVE_ACROSS
      : serverEnvironment.workflowsLiveAcross(JSON.stringify(environmentIds)),
  );
  const shells = useQuietThreadShells();
  const nowMinute = useNowMinute();
  // 0 keeps every decision visible when the minute clock cannot be read.
  const now = notchTimestampMs(nowMinute) ?? 0;

  const questionSources = across.flatMap(({ environmentId, result }) =>
    result._tag !== "Success"
      ? []
      : result.value.questions.flatMap((question) => {
          const view = readWorkflowQuestion(question);
          const source = notchDecisionSourceFromQuestion(environmentId, question, {
            title: view.title,
            choices: view.choices.map((choice) => ({
              value: choice.value,
              description: choice.description,
              requireReason: choice.requireReason,
            })),
          });
          return source === null ? [] : [source];
        }),
  );
  const threadSources = environmentIds.flatMap((environmentId) =>
    workflowInboxThreadRows(
      shells.filter((shell) => shell.environmentId === environmentId),
    ).flatMap((row) =>
      row.thread === undefined ? [] : [notchDecisionSourceFromThread(environmentId, row.thread)],
    ),
  );
  const sources: ReadonlyArray<NotchDecisionSource> = [...questionSources, ...threadSources];
  const decisions = visibleNotchDecisions(sources, {
    enabled: settings.enabled,
    expiryMinutes: settings.expiryMinutes,
    now,
  });

  return { decisions, now };
}

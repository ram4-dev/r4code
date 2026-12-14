import type { EnvironmentId, ThreadId, WorkflowQuestion } from "@t3tools/contracts";

/** A decision as Q1's inbox holds it open, from whichever connected environment asked. */
export interface NotchDecisionSource {
  readonly environmentId: EnvironmentId;
  readonly kind: "workflow-question" | "thread-question" | "authorization";
  readonly title: string;
  readonly askedAt: string;
  /** What the panel answers it with; null for what only the thread can answer. */
  readonly answer: {
    readonly runId: string;
    readonly name: string;
    readonly askedAt: string;
    readonly choices: ReadonlyArray<NotchDecisionChoice>;
  } | null;
  readonly threadId: ThreadId | null;
}

export interface NotchDecisionChoice {
  readonly value: string;
  readonly description: string | null;
  readonly requireReason: boolean;
}

export interface NotchDecision extends NotchDecisionSource {
  readonly key: string;
}

/**
 * Epoch ms for a decision timestamp. The renderer's minute clock produces `YYYY-MM-DDTHH:mm`
 * with no zone, and a decision's `askedAt` is UTC; reading the former as local time would shift
 * every decision by the host's UTC offset, so a zoneless value is read as UTC.
 */
export function notchTimestampMs(value: string): number | null {
  const normalized = value.includes("T") ? value : value.replace(" ", "T");
  const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized);
  const time = Date.parse(zoned ? normalized : `${normalized}Z`);
  return Number.isNaN(time) ? null : time;
}

const askedAtTime = (askedAt: string): number | null => notchTimestampMs(askedAt);

/** Everything a workflow question contributes to a decision, or null when it could not be read. */
export function notchDecisionSourceFromQuestion(
  environmentId: EnvironmentId,
  question: WorkflowQuestion,
  view: { readonly title: string; readonly choices: ReadonlyArray<NotchDecisionChoice> },
): NotchDecisionSource | null {
  if (askedAtTime(question.askedAt) === null) return null;
  return {
    environmentId,
    kind: "workflow-question",
    title: view.title,
    askedAt: question.askedAt,
    answer: {
      runId: question.runId,
      name: question.name,
      askedAt: question.askedAt,
      choices: view.choices,
    },
    threadId: question.thread === null ? null : (question.thread.threadId as ThreadId),
  };
}

/** One decision per inbox thread row (a question or an authorization). */
export function notchDecisionSourceFromThread(
  environmentId: EnvironmentId,
  row: {
    readonly threadId: ThreadId;
    readonly kind: "question" | "authorization";
    readonly title: string;
    readonly askedAt: string;
  },
): NotchDecisionSource {
  return {
    environmentId,
    kind: row.kind === "authorization" ? "authorization" : "thread-question",
    title: row.title,
    askedAt: row.askedAt,
    answer: null,
    threadId: row.threadId,
  };
}

export interface NotchDecisionOptions {
  /** Without opt-in there is no notch: the list comes back empty. */
  readonly enabled: boolean;
  readonly expiryMinutes: number;
  readonly now: number;
}

/** The visible decisions, newest first, without the expired ones. */
export function visibleNotchDecisions(
  sources: ReadonlyArray<NotchDecisionSource>,
  options: NotchDecisionOptions,
): ReadonlyArray<NotchDecision> {
  if (!options.enabled) return [];
  return sources
    .map((source) => ({ ...source, key: notchDecisionKey(source) }))
    .filter((decision) => {
      const expiresAt = notchDecisionExpiresAt(decision, options.expiryMinutes);
      return expiresAt === null || expiresAt > options.now;
    })
    .toSorted(
      (left, right) =>
        (askedAtTime(right.askedAt) ?? Number.NEGATIVE_INFINITY) -
          (askedAtTime(left.askedAt) ?? Number.NEGATIVE_INFINITY) ||
        left.key.localeCompare(right.key),
    );
}

/** When a decision stops showing; null when its askedAt is not a date. */
export function notchDecisionExpiresAt(
  decision: Pick<NotchDecision, "askedAt">,
  expiryMinutes: number,
): number | null {
  const askedAt = askedAtTime(decision.askedAt);
  return askedAt === null ? null : askedAt + expiryMinutes * 60_000;
}

const notchDecisionKey = (source: NotchDecisionSource): string => {
  if (source.kind === "workflow-question" && source.answer !== null) {
    return `workflow:${source.environmentId}:${source.answer.runId}:${source.answer.name}:${source.askedAt}`;
  }
  // A source with neither a run nor a thread has nothing else that names it.
  if (source.threadId !== null) return `thread:${source.environmentId}:${source.threadId}`;
  return `own:${source.environmentId}:${source.kind}:${source.askedAt}`;
};

export type NotchAnswerBlock = "disabled" | "locked" | "denied" | "closed" | "expired";

/**
 * Why the panel cannot send the answer right now. null when it can.
 * Evaluated before every send, not only while drawing.
 */
export function notchAnswerBlocked(input: {
  readonly decision: NotchDecision;
  readonly now: number;
  readonly expiryMinutes: number;
  readonly locked: boolean;
  readonly canAnswer: boolean;
  /** The keys the inbox has open at this instant. */
  readonly openKeys: ReadonlySet<string>;
}): NotchAnswerBlock | null {
  if (input.decision.answer === null) return "disabled";
  if (input.locked) return "locked";
  if (!input.canAnswer) return "denied";
  if (!input.openKeys.has(input.decision.key)) return "closed";
  const expiresAt = notchDecisionExpiresAt(input.decision, input.expiryMinutes);
  if (expiresAt !== null && expiresAt <= input.now) return "expired";
  return null;
}

/**
 * While the screen is locked the panel shows neither the title nor the choices.
 * Returns null when they have to stay hidden.
 */
export function notchDecisionTitle(decision: NotchDecision, locked: boolean): string | null {
  return locked ? null : decision.title;
}

export interface NotchNotificationContent {
  readonly title: string;
  readonly body: string | null;
  /** Whether a click may open the decision's thread; false while the lock hides which decision it is. */
  readonly opensThread: boolean;
}

/**
 * What the system notification center may show. While the screen is locked, or its state is not
 * confirmed to be off, only the neutral title leaves this process: no decision text, and a click
 * may not open a thread either.
 */
export function notchNotificationContent(
  decision: NotchDecision,
  options: { readonly locked: boolean; readonly neutralTitle: string },
): NotchNotificationContent {
  if (options.locked) return { title: options.neutralTitle, body: null, opensThread: false };
  return { title: decision.title, body: options.neutralTitle, opensThread: true };
}

/** The decision after `key`, or the first one; null when none is left. */
export function notchNextDecision(
  decisions: ReadonlyArray<NotchDecision>,
  key: string | null,
): NotchDecision | null {
  if (key === null) return decisions[0] ?? null;
  const at = decisions.findIndex((decision) => decision.key === key);
  if (at === -1) return decisions[0] ?? null;
  return decisions[at + 1] ?? null;
}

/** A stable fingerprint of what is visible, so the main process is not told what did not change. */
export function notchDecisionsFingerprint(decisions: ReadonlyArray<NotchDecision>): string {
  return JSON.stringify(decisions.map((decision) => [decision.key, decision.title]));
}

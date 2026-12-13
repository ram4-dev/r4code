import { useRouter } from "@tanstack/react-router";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  NOTCH_CHANNEL_NAME,
  type NotchChannelMessage,
  type NotchInteraction,
  type NotchView,
} from "./notchChannel";
import {
  notchAnswerBlocked,
  notchDecisionTitle,
  type NotchAnswerBlock,
  type NotchDecision,
  type NotchDecisionChoice,
} from "./notchDecisions.logic";
import { notchInteractionTarget, notchView } from "./notchView.logic";
import { useNotchDecisions } from "./useNotchDecisions";

const failureText = (result: {
  readonly cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"];
}) => {
  const failure = squashAtomCommandFailure(result);
  if (failure !== null && typeof failure === "object") {
    const { problem, message } = failure as { problem?: unknown; message?: unknown };
    if (typeof problem === "string" && problem !== "") return problem;
    if (typeof message === "string" && message !== "") return message;
  }
  return String(failure);
};

/**
 * The main window's side of the notch: it decides what the notch window draws, answers for it,
 * opens the threads it asks for, and when the decisions are meant to reach the system notification
 * center, it announces each new one there. The notch window itself only draws and reports back.
 */
export function NotchDecisionCoordinator() {
  const gt = useGT();
  const router = useRouter();
  const { decisions } = useNotchDecisions();
  const settings = useClientSettings((current) => ({
    enabled: current.notchDecisionsEnabled,
    surface: current.notchDecisionSurface,
    silent: current.notchDecisionSilent,
    expiryMinutes: current.notchDecisionExpiryMinutes,
  }));
  const answer = useAtomCommand(serverEnvironment.answerWorkflowQuestion, {
    label: "notch answer",
    reportFailure: false,
  });
  const bridge = window.desktopBridge;

  const [answered, setAnswered] = useState<ReadonlySet<string>>(() => new Set());
  const [picked, setPicked] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(!settings.silent);
  const [pending, setPending] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [menuBarHeight, setMenuBarHeight] = useState<number | null>(null);
  const [contentHeight, setContentHeight] = useState(0);

  const open = decisions.filter((decision) => !answered.has(decision.key));
  const current = open.find((decision) => decision.key === picked) ?? open[0] ?? null;

  const openKeys = open.map((decision) => decision.key).join("\u0000");
  const [seenOpenKeys, setSeenOpenKeys] = useState(openKeys);
  if (openKeys !== seenOpenKeys) {
    setSeenOpenKeys(openKeys);
    if (!settings.silent) setExpanded(true);
  }

  const currentKey = current?.key ?? null;
  const [shownKey, setShownKey] = useState(currentKey);
  if (currentKey !== shownKey) {
    setShownKey(currentKey);
    setProblem(null);
  }

  const view = notchView({
    decisions: open,
    current,
    locked,
    expanded,
    pending,
    problem,
    menuBarHeight,
  });

  const channel = useRef<BroadcastChannel | null>(null);
  const latestView = useRef<NotchView | null>(null);
  const announced = useRef(new Set<string>());

  const blockageText = (block: NotchAnswerBlock): string => {
    switch (block) {
      case "disabled":
        return gt`This decision is answered by opening the thread.`;
      case "locked":
        return gt`The screen is locked.`;
      case "denied":
        return gt`You don't have permission to answer this decision.`;
      case "closed":
        return gt`This decision is already closed.`;
      case "expired":
        return gt`This decision expired.`;
    }
  };

  const submit = async (decision: NotchDecision, choice: NotchDecisionChoice, reason: string) => {
    if (decision.answer === null) return;
    setProblem(null);
    setPending(choice.value);
    const result = await answer({
      environmentId: decision.environmentId,
      input: {
        runId: decision.answer.runId,
        name: decision.answer.name,
        askedAt: decision.answer.askedAt,
        choice: choice.value,
        ...(reason === "" ? {} : { reason }),
      },
    });
    setPending(null);
    if (result._tag === "Failure") {
      setProblem(failureText(result));
      return;
    }
    setAnswered((answeredKeys) => new Set(answeredKeys).add(decision.key));
    setPicked(null);
    setProblem(null);
  };

  const interact = (interaction: NotchInteraction) => {
    switch (interaction.type) {
      case "expand":
        setExpanded(true);
        return;
      case "collapse":
        setExpanded(false);
        return;
      case "open-thread": {
        const target = notchInteractionTarget(open, interaction);
        if (target === null || target.threadId === null) return;
        void bridge?.revealWindow().catch(() => undefined);
        void router.navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: target.environmentId, threadId: target.threadId },
        });
        return;
      }
      case "answer": {
        // The key, not the drawn decision: a new decision may have arrived since the panel drew.
        const target = notchInteractionTarget(open, interaction);
        if (target === null || target.answer === null || pending !== null) return;
        const choice = target.answer.choices.find(
          (candidate) => candidate.value === interaction.choice,
        );
        if (choice === undefined) return;
        const reason = interaction.reason.trim();
        if (choice.requireReason && reason === "") {
          setProblem(gt`This choice needs a reason.`);
          return;
        }
        const block = notchAnswerBlocked({
          decision: target,
          now: Date.now(),
          expiryMinutes: settings.expiryMinutes,
          locked,
          canAnswer:
            appAtomRegistry.get(
              serverEnvironment.answerWorkflowQuestion.permissionAtom(target.environmentId),
            ) === true,
          openKeys: new Set(open.map((decision) => decision.key)),
        });
        if (block !== null) {
          setProblem(blockageText(block));
          return;
        }
        void submit(target, choice, reason);
        return;
      }
    }
  };

  const onChannelMessage = useEffectEvent((message: NotchChannelMessage) => {
    switch (message.type) {
      case "view":
        return;
      case "height":
        setContentHeight(message.height);
        return;
      case "ready": {
        const latest = latestView.current;
        if (latest !== null) {
          channel.current?.postMessage({
            type: "view",
            view: latest,
          } satisfies NotchChannelMessage);
        }
        return;
      }
      case "interaction":
        interact(message.interaction);
        return;
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the notch window is another renderer of this app, reachable only through a channel
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const broadcast = new BroadcastChannel(NOTCH_CHANNEL_NAME);
    channel.current = broadcast;
    broadcast.onmessage = (event: MessageEvent<NotchChannelMessage>) => {
      onChannelMessage(event.data);
    };
    return () => {
      channel.current = null;
      broadcast.close();
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the notch window learns a new view only when the main window sends one
  useEffect(() => {
    latestView.current = view;
    channel.current?.postMessage({ type: "view", view } satisfies NotchChannelMessage);
  }, [view]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the screen lock the desktop host owns, so a locked screen never shows a title or a choice
  useEffect(() => {
    if (!bridge) return;
    let live = true;
    void bridge.getNotchLocked().then((value) => {
      if (live) setLocked(value);
    });
    const stop = bridge.onNotchLockChange(setLocked);
    return () => {
      live = false;
      stop();
    };
  }, [bridge]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads where the desktop host puts the panel, which the renderer cannot measure for itself
  useEffect(() => {
    if (!bridge) return;
    let live = true;
    void bridge.getNotchLayout().then((value) => {
      if (live) setMenuBarHeight(value?.menuBarHeight ?? null);
    });
    return () => {
      live = false;
    };
  }, [bridge]);

  const wantsPanel = settings.enabled && settings.surface !== "notifications" && open.length > 0;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the notch window is a separate desktop surface that only the main process can create and show
  useEffect(() => {
    void bridge?.showNotchPanel(wantsPanel);
  }, [bridge, wantsPanel]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop host owns the notch window's size, which only the panel can measure
  useEffect(() => {
    void bridge?.setNotchPanel(
      wantsPanel
        ? { visible: true, count: open.length, height: Math.round(contentHeight) }
        : { visible: false, count: 0, height: 0 },
    );
  }, [bridge, wantsPanel, open.length, contentHeight]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the system notification center is an external surface that only changes with the decisions it announces
  useEffect(() => {
    if (!bridge) return;
    if (!settings.enabled || settings.surface === "notch") return;
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    for (const decision of decisions) {
      if (announced.current.has(decision.key)) continue;
      announced.current.add(decision.key);
      try {
        const notification = new Notification(
          notchDecisionTitle(decision, false) ?? decision.title,
          {
            body: gt`Decision needed`,
            tag: decision.key,
            silent: settings.silent,
          },
        );
        notification.addEventListener("click", () => {
          notification.close();
          window.focus();
          void window.desktopBridge?.revealWindow().catch(() => undefined);
          if (decision.threadId === null) {
            void router.navigate({ to: "/workflows" });
            return;
          }
          void router.navigate({
            to: "/$environmentId/$threadId",
            params: { environmentId: decision.environmentId, threadId: decision.threadId },
          });
        });
      } catch {
        // Some platforms expose Notification but reject desktop presentation.
      }
    }
  }, [bridge, decisions, gt, router, settings]);

  return null;
}

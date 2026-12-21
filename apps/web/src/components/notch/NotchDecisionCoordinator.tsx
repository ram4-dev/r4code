import { useRouter } from "@tanstack/react-router";
import type {
  NotchDecisionSettings,
  NotchDisplayPreference,
  NotchDisplayRevision,
  NotchLayout,
  NotchSettingsField,
  NotchSettingsRevision,
} from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import {
  acknowledgeNotchDisplayRevision,
  acknowledgeNotchSettingsRevision,
  getClientId,
  setNotchDecisionSettings,
  setNotchDisplayPreference,
} from "../../lib/backgroundActivityReporter";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { notchDisplayEnvironment } from "../../state/notchDisplay";
import { notchSettingsEnvironment } from "../../state/notchSettings";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useEnvironmentQuery } from "../../state/query";
import {
  notchChannelName,
  type NotchChannelMessage,
  type NotchInteraction,
  type NotchView,
} from "./notchChannel";
import {
  notchAnswerBlocked,
  notchNotificationContent,
  type NotchAnswerBlock,
  type NotchDecision,
  type NotchDecisionChoice,
} from "./notchDecisions.logic";
import { applyNotchSettingsUpdate } from "./notchSettingsUpdate.logic";
import { notchExpansionAfterDecisions, notchExpansionAfterSettings } from "./notchExpansion.logic";
import { nextNotchKey, notchInteractionTarget, notchView } from "./notchView.logic";
import { useNotchDecisions } from "./useNotchDecisions";

type NotchAnswerInteraction = Extract<NotchInteraction, { type: "answer" }>;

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
    display: current.notchDisplay,
  }));
  const answer = useAtomCommand(serverEnvironment.answerWorkflowQuestion, {
    label: "notch answer",
    reportFailure: false,
  });
  const bridge = window.desktopBridge;
  const notchSupported =
    bridge !== undefined &&
    typeof bridge.getClientPlatform === "function" &&
    bridge.getClientPlatform() === "darwin";
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const [clientId] = useState(() => getClientId());
  const notchDisplayQuery = useEnvironmentQuery(
    notchSupported && primaryEnvironmentId !== null
      ? notchDisplayEnvironment.state({ environmentId: primaryEnvironmentId, input: { clientId } })
      : null,
  );
  const serverNotchDisplay = notchDisplayQuery.data?.display;
  const serverNotchRevision = notchDisplayQuery.data?.revision;
  const notchSettingsQuery = useEnvironmentQuery(
    notchSupported && primaryEnvironmentId !== null
      ? notchSettingsEnvironment.state({
          environmentId: primaryEnvironmentId,
          input: { clientId },
        })
      : null,
  );
  const serverNotchSettings = notchSettingsQuery.data?.settings;
  const serverNotchSettingsRevision = notchSettingsQuery.data?.revision;
  const serverNotchSettingsChanged = notchSettingsQuery.data?.changed;

  const [answered, setAnswered] = useState<ReadonlySet<string>>(() => new Set());
  const [picked, setPicked] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(!settings.silent);
  const [silentState, setSilentState] = useState(settings.silent);
  const [pending, setPending] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [locked, setLocked] = useState<boolean | null>(null);
  // Any lock state but a confirmed "not locked" hides the decision's text and actions.
  const screenLocked = locked !== false;
  const [layout, setLayout] = useState<NotchLayout | null>(null);
  const [pointer, setPointer] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const [contentHeight, setContentHeight] = useState(0);
  const [channelToken, setChannelToken] = useState<string | null>(null);

  const open = decisions.filter((decision) => !answered.has(decision.key));
  const current = open.find((decision) => decision.key === picked) ?? open[0] ?? null;

  const openKeys = open.map((decision) => decision.key).join("\u0000");
  const [seenOpenKeys, setSeenOpenKeys] = useState(openKeys);
  if (openKeys !== seenOpenKeys) {
    setSeenOpenKeys(openKeys);
    setExpanded(notchExpansionAfterDecisions({ silent: settings.silent, count: open.length }));
  }

  if (silentState !== settings.silent) {
    setSilentState(settings.silent);
    setExpanded(
      (current) =>
        notchExpansionAfterSettings({ silent: silentState, expanded: current }, settings.silent)
          .expanded,
    );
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
    locked: screenLocked,
    expanded,
    pending,
    problem,
    menuBarHeight: layout?.menuBarHeight ?? null,
    ...(layout?.topBand === undefined ? {} : { topBand: layout.topBand }),
    ...(layout?.accessibility === undefined ? {} : { accessibility: layout.accessibility }),
  });

  const channel = useRef<BroadcastChannel | null>(null);
  const latestView = useRef<NotchView | null>(null);
  const announced = useRef(new Set<string>());
  const notified = useRef(new Map<string, Notification>());
  const inFlight = useRef(new Set<string>());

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

  // The lock the main process holds now, not the one this window last drew: the screen can lock
  // between drawing a question and answering it.
  const refuseWhileLocked = async (): Promise<boolean> => {
    // Only a confirmed unlock answers; an unknown or unreadable lock is treated as locked.
    const lockedNow = await window.desktopBridge?.getNotchLocked().catch(() => true);
    if (lockedNow === false) {
      setLocked(false);
      return false;
    }
    setLocked(true);
    setProblem(blockageText("locked"));
    return true;
  };

  const submit = async (decision: NotchDecision, choice: NotchDecisionChoice, reason: string) => {
    if (decision.answer === null) return;
    setProblem(null);
    setPending(choice.value);
    // A choice picked before the screen locked must not leave after it.
    if (await refuseWhileLocked()) {
      setPending(null);
      return;
    }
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

  const answerFromPanel = async (interaction: NotchAnswerInteraction) => {
    if (inFlight.current.has(interaction.key)) return;
    inFlight.current.add(interaction.key);
    const release = () => {
      inFlight.current.delete(interaction.key);
    };
    // The panel may still show a question the screen locked after it drew.
    if (await refuseWhileLocked()) {
      release();
      return;
    }
    // The key, not the drawn decision: a new decision may have arrived since the panel drew.
    const target = notchInteractionTarget(open, interaction);
    if (target === null || target.answer === null || pending !== null) {
      release();
      return;
    }
    const choice = target.answer.choices.find(
      (candidate) => candidate.value === interaction.choice,
    );
    if (choice === undefined) {
      release();
      return;
    }
    const reason = interaction.reason.trim();
    if (choice.requireReason && reason === "") {
      setProblem(gt`This choice needs a reason.`);
      release();
      return;
    }
    const block = notchAnswerBlocked({
      decision: target,
      now: Date.now(),
      expiryMinutes: settings.expiryMinutes,
      locked: screenLocked,
      canAnswer:
        appAtomRegistry.get(
          serverEnvironment.answerWorkflowQuestion.permissionAtom(target.environmentId),
        ) === true,
      openKeys: new Set(open.map((decision) => decision.key)),
    });
    if (block !== null) {
      setProblem(blockageText(block));
      release();
      return;
    }
    await submit(target, choice, reason);
    release();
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
      case "next":
        setPicked(nextNotchKey(open, current?.key ?? null));
        return;
      case "answer": {
        // Answering has to ask the main process for the lock first, so it cannot be synchronous.
        void answerFromPanel(interaction);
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
      case "pointer":
        setPointer(message.pointer);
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the notch display preference so the server can answer MCP reads
  useEffect(() => {
    if (!notchSupported) return;
    setNotchDisplayPreference(settings.display);
  }, [notchSupported, settings.display]);

  const applyServerNotchDisplay = useEffectEvent(
    (display: NotchDisplayPreference, revision: NotchDisplayRevision) => {
      setNotchDisplayPreference(display);
      if (display !== settings.display) {
        void updateClientSettings({ notchDisplay: display });
      }
      acknowledgeNotchDisplayRevision(revision);
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server pushes a notch display change made through MCP into this device's client settings
  useEffect(() => {
    if (!notchSupported || serverNotchDisplay === undefined || serverNotchRevision === undefined) {
      return;
    }
    applyServerNotchDisplay(serverNotchDisplay, serverNotchRevision);
  }, [notchSupported, serverNotchDisplay, serverNotchRevision]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the notch decision settings so the server can answer MCP reads
  useEffect(() => {
    if (!notchSupported) return;
    setNotchDecisionSettings({
      enabled: settings.enabled,
      surface: settings.surface,
      silent: settings.silent,
      expiryMinutes: settings.expiryMinutes,
    });
  }, [notchSupported, settings.enabled, settings.surface, settings.silent, settings.expiryMinutes]);

  const applyServerNotchSettings = useEffectEvent(
    (
      next: NotchDecisionSettings,
      revision: NotchSettingsRevision,
      changed: ReadonlyArray<NotchSettingsField> | undefined,
    ) => {
      const { settings: merged, patch } = applyNotchSettingsUpdate(
        {
          enabled: settings.enabled,
          surface: settings.surface,
          silent: settings.silent,
          expiryMinutes: settings.expiryMinutes,
        },
        next,
        changed,
      );
      setNotchDecisionSettings(merged);
      if (Object.keys(patch).length > 0) {
        void updateClientSettings(patch);
      }
      acknowledgeNotchSettingsRevision(revision);
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server pushes notch decision settings made through MCP into this device's client settings
  useEffect(() => {
    if (
      !notchSupported ||
      serverNotchSettings === undefined ||
      serverNotchSettingsRevision === undefined
    ) {
      return;
    }
    applyServerNotchSettings(
      serverNotchSettings,
      serverNotchSettingsRevision,
      serverNotchSettingsChanged,
    );
  }, [
    notchSupported,
    serverNotchSettings,
    serverNotchSettingsRevision,
    serverNotchSettingsChanged,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the notch window is another renderer of this app, reachable only through the channel the host names
  useEffect(() => {
    if (channelToken === null || typeof BroadcastChannel === "undefined") return;
    const broadcast = new BroadcastChannel(notchChannelName(channelToken));
    channel.current = broadcast;
    broadcast.onmessage = (event: MessageEvent<NotchChannelMessage>) => {
      onChannelMessage(event.data);
    };
    // The panel may have announced itself before this channel opened; the latest view is the answer.
    const latest = latestView.current;
    if (latest !== null) {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel takes no target origin
      broadcast.postMessage({ type: "view", view: latest } satisfies NotchChannelMessage);
    }
    return () => {
      channel.current = null;
      broadcast.close();
    };
  }, [channelToken]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the notch window learns a new view only when the main window sends one
  useEffect(() => {
    latestView.current = view;
    channel.current?.postMessage({ type: "view", view } satisfies NotchChannelMessage);
  }, [view]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the screen lock the desktop host owns, so a locked screen never shows a title or a choice
  useEffect(() => {
    if (!bridge) return;
    let live = true;
    void bridge
      .getNotchLocked()
      .then((value) => {
        if (live) setLocked(value);
      })
      .catch(() => undefined);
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
    const apply = (value: NotchLayout | null) => {
      if (live) setLayout(value);
    };
    const refresh = () => {
      void bridge
        .getNotchLayout()
        .then(apply)
        .catch(() => undefined);
    };
    refresh();
    const stop = bridge.onNotchAccessibilityChange?.((value) => {
      if (value === null) refresh();
      else apply(value);
    });
    window.addEventListener("focus", refresh);
    return () => {
      live = false;
      stop?.();
      window.removeEventListener("focus", refresh);
    };
  }, [bridge]);

  const wantsPanel = settings.enabled && settings.surface !== "notifications" && open.length > 0;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the notch window is a separate desktop surface that only the main process can create and show
  useEffect(() => {
    let live = true;
    void bridge
      ?.showNotchPanel(wantsPanel)
      .then((token) => {
        if (live) setChannelToken(token ?? null);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [bridge, wantsPanel]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the notch window is a separate surface the host must hide when nobody feeds it
  useEffect(() => {
    return () => {
      void bridge?.showNotchPanel(false).catch(() => undefined);
    };
  }, [bridge]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop host owns the notch window's size, which only the panel can measure
  useEffect(() => {
    void bridge?.setNotchPanel(
      wantsPanel
        ? {
            visible: true,
            count: open.length,
            height: Math.round(contentHeight),
            notchDisplay: settings.display,
            ...(pointer === null ? {} : { pointer }),
          }
        : { visible: false, count: 0, height: 0, notchDisplay: settings.display },
    );
  }, [bridge, wantsPanel, open.length, contentHeight, pointer, settings.display]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the system notification center is an external surface that only changes with the decisions it announces
  useEffect(() => {
    if (!bridge) return;
    if (!settings.enabled || settings.surface === "notch") return;
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    for (const decision of decisions) {
      if (announced.current.has(decision.key)) continue;
      announced.current.add(decision.key);
      try {
        const content = notchNotificationContent(decision, {
          locked: screenLocked,
          neutralTitle: gt`Decision needed`,
        });
        const notification = new Notification(content.title, {
          ...(content.body === null ? {} : { body: content.body }),
          tag: decision.key,
          silent: settings.silent,
        });
        notified.current.set(decision.key, notification);
        notification.addEventListener("close", () => notified.current.delete(decision.key));
        notification.addEventListener("click", () => {
          notification.close();
          window.focus();
          void window.desktopBridge?.revealWindow().catch(() => undefined);
          if (!content.opensThread) return;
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
  }, [bridge, decisions, gt, router, screenLocked, settings]);

  // The lock hides what the notification center already shows: a sensitive title cannot stay.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes notifications the system notification center holds outside React
  useEffect(() => {
    if (!screenLocked) return;
    for (const notification of notified.current.values()) notification.close();
    notified.current.clear();
  }, [screenLocked]);

  return null;
}

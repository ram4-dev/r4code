/* oxlint-disable t3code/no-native-title-tooltip -- The notch window is sized to this card, so a portaled tooltip would be clipped; the OS draws the native one outside it. */
import { T, useGT, Var } from "gt-react";
import { LockIcon, MessageCircleQuestionIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { observeResize } from "../../lib/observeResize";
import { Textarea } from "../ui/textarea";
import {
  notchChannelName,
  notchChannelToken,
  type NotchChannelMessage,
  type NotchInteraction,
  type NotchView,
} from "./notchChannel";
import { redactNotchDecision } from "./notchView.logic";

/**
 * What fills the notch window: only what the main window decided, drawn. Every interaction goes
 * back over the channel. The host's lock arrives only as pushed changes: this window is not a
 * trusted IPC sender, so it never asks for it.
 */
export function NotchPanel() {
  const gt = useGT();
  // The token comes from the URL the desktop host loaded this window with, so it never changes.
  const token = useState(() => notchChannelToken(window.location.hash))[0];
  const bridge = window.desktopBridge;
  const [hostLocked, setHostLocked] = useState<boolean | null>(null);
  const [view, setView] = useState<NotchView | null>(null);
  const [reason, setReason] = useState("");
  const [missingReason, setMissingReason] = useState(false);
  const channel = useRef<BroadcastChannel | null>(null);
  const root = useRef<HTMLDivElement | null>(null);
  const firstChoice = useRef<HTMLButtonElement | null>(null);
  const shownKey = useRef<string | null>(null);
  const lastPointer = useRef<{ readonly x: number; readonly y: number } | null>(null);

  const decisionKey = view?.decision?.key ?? null;
  if (shownKey.current !== decisionKey) {
    shownKey.current = decisionKey;
    setReason("");
    setMissingReason(false);
  }

  const hasView = view !== null;
  const expanded = view !== null && view.expanded && view.decision !== null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the main window is another renderer that reaches this one only through a channel
  useEffect(() => {
    if (token === null || typeof BroadcastChannel === "undefined") return;
    const broadcast = new BroadcastChannel(notchChannelName(token));
    channel.current = broadcast;
    broadcast.onmessage = (event: MessageEvent<NotchChannelMessage>) => {
      if (event.data?.type === "view") setView(event.data.view);
    };
    // Without this the panel would draw nothing until the main window's view next changed.
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel takes no target origin
    broadcast.postMessage({ type: "ready" } satisfies NotchChannelMessage);
    return () => {
      channel.current = null;
      broadcast.close();
    };
  }, [token]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the lock is pushed by the desktop host; the panel is not a trusted IPC sender and must not ask for it
  useEffect(() => {
    if (!bridge) return;
    return bridge.onNotchLockChange(setHostLocked);
  }, [bridge]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop host needs the pointer position to toggle click-through on undrawn areas
  useEffect(() => {
    if (token === null) return;
    let frame: number | null = null;
    let pending: { readonly x: number; readonly y: number } | null = null;
    const flush = () => {
      frame = null;
      if (pending === null) return;
      lastPointer.current = pending;
      channel.current?.postMessage({
        type: "pointer",
        pointer: pending,
      } satisfies NotchChannelMessage);
      pending = null;
    };
    const onPointerMove = (event: PointerEvent) => {
      const next = { x: Math.round(event.clientX), y: Math.round(event.clientY) };
      const previous = lastPointer.current;
      if (previous !== null && previous.x === next.x && previous.y === next.y) return;
      pending = next;
      if (frame === null) frame = requestAnimationFrame(flush);
    };
    const onPointerLeave = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      pending = { x: -1, y: -1 };
      flush();
    };
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onPointerLeave);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onPointerMove);
      document.documentElement.removeEventListener("pointerleave", onPointerLeave);
    };
  }, [token]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the drawn height to the desktop host, which sizes the notch window to it
  useEffect(() => {
    const element = root.current;
    if (!hasView || element === null) return;
    return observeResize(element, (entries) => {
      const height = Math.ceil(entries.at(-1)?.contentRect.height ?? 0);
      channel.current?.postMessage({ type: "height", height } satisfies NotchChannelMessage);
    });
  }, [hasView]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves focus into the panel's first choice when it expands
  useEffect(() => {
    if (!expanded) return;
    firstChoice.current?.focus();
  }, [expanded]);

  if (token === null) return null;
  if (view === null) return null;

  // An unknown lock must not redact by itself: while the main window is alive its view already
  // carries the authoritative lock, and only a pushed lock from the host redacts the panel.
  const locked = view.locked || hostLocked === true;
  const decision =
    view.decision === null || !locked ? view.decision : redactNotchDecision(view.decision);
  const asksReason = decision !== null && decision.choices.some((choice) => choice.requireReason);
  const post = (interaction: NotchInteraction) => {
    channel.current?.postMessage({
      type: "interaction",
      interaction,
    } satisfies NotchChannelMessage);
  };

  return (
    <div
      ref={root}
      role="region"
      aria-label={gt`Notch decisions`}
      className="fixed inset-x-0 top-0 flex flex-col items-center bg-transparent"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !view.expanded) return;
        event.stopPropagation();
        post({ type: "collapse" });
      }}
    >
      {view.topBand === undefined ? (
        view.menuBarHeight === null ? null : (
          <div
            aria-hidden
            className="w-[220px] rounded-b-xl bg-black"
            style={{ height: view.menuBarHeight }}
          />
        )
      ) : (
        <div
          aria-hidden
          data-notch-drawn
          className="pointer-events-none absolute rounded-b-xl bg-black"
          style={{
            left: view.topBand.x,
            top: view.topBand.y,
            width: view.topBand.width,
            height: view.topBand.height,
          }}
        />
      )}
      <div
        className="flex flex-col items-center"
        style={
          view.topBand !== undefined && view.menuBarHeight !== null
            ? { paddingTop: view.menuBarHeight }
            : undefined
        }
      >
        {locked ? (
          <div
            role="status"
            className="flex items-center gap-1.5 rounded-full bg-black px-3 py-1 text-xs font-medium text-white shadow-lg"
          >
            <LockIcon aria-hidden className="size-3.5" />
            <span aria-hidden>{view.count}</span>
            <span className="sr-only">
              <T>Decisions hidden: screen locked</T>
            </span>
          </div>
        ) : expanded && decision !== null ? (
          <div className="w-[460px] max-w-[calc(100vw-24px)] rounded-2xl border border-white/10 bg-black/95 px-3 py-2 text-white shadow-2xl">
            <div className="flex items-baseline gap-2">
              <h2
                aria-live="polite"
                title={decision.title ?? undefined}
                className="min-w-0 flex-1 truncate text-sm font-medium"
              >
                {decision.title}
              </h2>
              <span className="shrink-0 text-2xs text-white/50">
                <T>
                  <Var>{decision.position}</Var> of <Var>{decision.total}</Var>
                </T>
              </span>
            </div>
            {decision.choices.length === 0 ? null : (
              <div className="mt-2 flex flex-col gap-1">
                {decision.choices.map((choice, index) => (
                  <button
                    key={choice.value}
                    ref={index === 0 ? firstChoice : undefined}
                    type="button"
                    disabled={view.pending !== null}
                    onClick={() => {
                      const trimmed = reason.trim();
                      if (choice.requireReason && trimmed === "") {
                        setMissingReason(true);
                        return;
                      }
                      setMissingReason(false);
                      post({
                        type: "answer",
                        key: decision.key,
                        choice: choice.value,
                        reason: trimmed,
                      });
                    }}
                    className="cursor-pointer rounded-lg border border-white/10 px-2.5 py-1.5 text-left transition-colors hover:border-white/25 hover:bg-white/5 focus-visible:ring-2 focus-visible:ring-white/40 focus-visible:ring-inset focus-visible:outline-none disabled:cursor-default disabled:opacity-60"
                  >
                    <span className="block truncate text-sm font-medium">{choice.value}</span>
                    {choice.description === null ? null : (
                      <span className="block line-clamp-2 text-xs text-white/60">
                        {choice.description}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
            {asksReason ? (
              <Textarea
                size="sm"
                rows={2}
                value={reason}
                onChange={(event) => {
                  setReason(event.target.value);
                  setMissingReason(false);
                }}
                aria-label={gt`Reason`}
                aria-invalid={missingReason}
                placeholder={gt`Why`}
                className="mt-2"
              />
            ) : null}
            {missingReason ? (
              <p className="mt-1 text-xs text-warning">
                <T>This option needs a reason.</T>
              </p>
            ) : null}
            <div className="mt-2 flex items-center gap-2">
              {view.problem === null ? null : (
                <p role="alert" className="min-w-0 flex-1 line-clamp-2 text-xs text-error">
                  {view.problem}
                </p>
              )}
              <div className="ml-auto flex shrink-0 items-center gap-2">
                {decision.canNext ? (
                  <button
                    type="button"
                    onClick={() => post({ type: "next" })}
                    className="cursor-pointer text-xs font-medium text-white/70 transition-colors hover:text-white focus-visible:ring-2 focus-visible:ring-white/40 focus-visible:ring-inset focus-visible:outline-none"
                  >
                    <T>Next</T>
                  </button>
                ) : null}
                {decision.canOpenThread ? (
                  <button
                    type="button"
                    onClick={() => post({ type: "open-thread", key: decision.key })}
                    className="shrink-0 cursor-pointer text-xs font-medium text-white/70 transition-colors hover:text-white focus-visible:ring-2 focus-visible:ring-white/40 focus-visible:ring-inset focus-visible:outline-none"
                  >
                    <T>Open thread</T>
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => post({ type: "expand" })}
            aria-label={gt`Show decisions`}
            className="flex cursor-pointer items-center gap-1.5 rounded-full bg-black px-3 py-1 text-xs font-medium text-white shadow-lg focus-visible:ring-2 focus-visible:ring-white/40 focus-visible:ring-inset focus-visible:outline-none"
          >
            <MessageCircleQuestionIcon aria-hidden className="size-3.5" />
            <span aria-hidden>{view.count}</span>
          </button>
        )}
      </div>
    </div>
  );
}

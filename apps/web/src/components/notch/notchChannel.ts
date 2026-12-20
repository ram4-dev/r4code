import type { NotchAccessibilityState } from "@t3tools/contracts";

/** The channel only this app run's main window and its notch panel share. */
export const notchChannelName = (token: string): string => `t3code-notch-${token}`;

/** The panel's token, carried in the notch window's URL: `#/notch?channel=<token>`. */
export function notchChannelToken(hash: string): string | null {
  const query = hash.indexOf("?");
  if (query === -1) return null;
  const token = new URLSearchParams(hash.slice(query + 1)).get("channel");
  return token === null || token === "" ? null : token;
}

export interface NotchChoiceView {
  readonly value: string;
  readonly description: string | null;
  readonly requireReason: boolean;
}

export interface NotchDecisionView {
  /** The decision's key, so an interaction says which decision it was drawn for. */
  readonly key: string;
  /** null with the screen locked: the panel shows no text about the decision. */
  readonly title: string | null;
  readonly position: number;
  readonly total: number;
  readonly choices: ReadonlyArray<NotchChoiceView>;
  readonly canOpenThread: boolean;
  /** Whether another open decision is there to advance to. */
  readonly canNext: boolean;
}

export interface NotchView {
  readonly expanded: boolean;
  readonly locked: boolean;
  readonly count: number;
  readonly decision: NotchDecisionView | null;
  /** The choice value being sent right now. */
  readonly pending: string | null;
  readonly problem: string | null;
  /** The menu bar's height, for the panel to draw below it; null before the host answers. */
  readonly menuBarHeight: number | null;
  /** Panel-local top band when the desktop host reports notch geometry. */
  readonly topBand?: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly accessibility?: NotchAccessibilityState;
}

export type NotchInteraction =
  | { readonly type: "expand" }
  | { readonly type: "collapse" }
  | {
      readonly type: "answer";
      readonly key: string;
      readonly choice: string;
      readonly reason: string;
    }
  | { readonly type: "open-thread"; readonly key: string }
  | { readonly type: "next" };

export type NotchChannelMessage =
  | { readonly type: "view"; readonly view: NotchView }
  | { readonly type: "interaction"; readonly interaction: NotchInteraction }
  | { readonly type: "height"; readonly height: number }
  | {
      readonly type: "pointer";
      readonly pointer: { readonly x: number; readonly y: number };
    }
  /** The panel opened its channel: the main window posts the view it already decided on. */
  | { readonly type: "ready" };

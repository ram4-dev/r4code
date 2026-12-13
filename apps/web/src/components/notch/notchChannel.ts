export const NOTCH_CHANNEL_NAME = "t3code-notch";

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
  | { readonly type: "open-thread"; readonly key: string };

export type NotchChannelMessage =
  | { readonly type: "view"; readonly view: NotchView }
  | { readonly type: "interaction"; readonly interaction: NotchInteraction }
  | { readonly type: "height"; readonly height: number }
  /** The panel opened its channel: the main window posts the view it already decided on. */
  | { readonly type: "ready" };

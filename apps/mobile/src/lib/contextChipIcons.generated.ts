import type { ImageSourcePropType } from "react-native";

export const CONTEXT_CHIP_ICON_SOURCES = {
  bot: require("../../../../packages/client-runtime/assets/context-chip-icons/bot.png"),
  "circle-dashed": require("../../../../packages/client-runtime/assets/context-chip-icons/circle-dashed.png"),
  film: require("../../../../packages/client-runtime/assets/context-chip-icons/film.png"),
  "git-merge": require("../../../../packages/client-runtime/assets/context-chip-icons/git-merge.png"),
  "git-pull-request-arrow": require("../../../../packages/client-runtime/assets/context-chip-icons/git-pull-request-arrow.png"),
  "git-pull-request-closed": require("../../../../packages/client-runtime/assets/context-chip-icons/git-pull-request-closed.png"),
  "git-pull-request-draft": require("../../../../packages/client-runtime/assets/context-chip-icons/git-pull-request-draft.png"),
  image: require("../../../../packages/client-runtime/assets/context-chip-icons/image.png"),
  "message-circle": require("../../../../packages/client-runtime/assets/context-chip-icons/message-circle.png"),
  "messages-square": require("../../../../packages/client-runtime/assets/context-chip-icons/messages-square.png"),
  "mouse-pointer-click": require("../../../../packages/client-runtime/assets/context-chip-icons/mouse-pointer-click.png"),
  server: require("../../../../packages/client-runtime/assets/context-chip-icons/server.png"),
  skill: require("../../../../packages/client-runtime/assets/context-chip-icons/skill.png"),
  terminal: require("../../../../packages/client-runtime/assets/context-chip-icons/terminal.png"),
} as const satisfies Readonly<Record<string, ImageSourcePropType>>;

export const PROVIDER_CHIP_ICONS: Readonly<
  Record<
    string,
    {
      readonly source: ImageSourcePropType;
      readonly tintsIcon: boolean;
      readonly accent?: string;
    }
  >
> = {
  claudeAgent: {
    source: require("../../../../packages/client-runtime/assets/context-chip-icons/provider-claudeAgent.png"),
    tintsIcon: false,
    accent: "#D97757",
  },
  codex: {
    source: require("../../../../packages/client-runtime/assets/context-chip-icons/provider-codex.png"),
    tintsIcon: true,
  },
  cursor: {
    source: require("../../../../packages/client-runtime/assets/context-chip-icons/provider-cursor.png"),
    tintsIcon: true,
  },
  fx: {
    source: require("../../../../packages/client-runtime/assets/context-chip-icons/provider-fx.png"),
    tintsIcon: true,
  },
  kiro: {
    source: require("../../../../packages/client-runtime/assets/context-chip-icons/provider-kiro.png"),
    tintsIcon: false,
    accent: "#9046FF",
  },
  muse: {
    source: require("../../../../packages/client-runtime/assets/context-chip-icons/provider-muse.png"),
    tintsIcon: false,
    accent: "#0081fb",
  },
  opencode: {
    source: require("../../../../packages/client-runtime/assets/context-chip-icons/provider-opencode.png"),
    tintsIcon: true,
  },
  pi: {
    source: require("../../../../packages/client-runtime/assets/context-chip-icons/provider-pi.png"),
    tintsIcon: true,
  },
  antigravity: {
    source: require("../../assets/antigravity.png"),
    tintsIcon: false,
    accent: "#5b87bf",
  },
};

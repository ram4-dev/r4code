import { isElectron } from "../env";

const NOTCH_WINDOW_HASH = "#/notch";

/** The notch window is a renderer of its own, loaded at `#/notch`. */
export const isNotchWindow = (): boolean =>
  isElectron && window.location.hash.startsWith(NOTCH_WINDOW_HASH);

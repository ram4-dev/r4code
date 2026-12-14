export interface NotchExpansion {
  readonly silent: boolean;
  readonly expanded: boolean;
}

/** Turning silent mode on collapses the panel; turning it off leaves the panel as it is. */
export function notchExpansionAfterSettings(
  current: { readonly silent: boolean; readonly expanded: boolean },
  silent: boolean,
): NotchExpansion {
  return { silent, expanded: silent && !current.silent ? false : current.expanded };
}

/**
 * What a change in the open decisions does to the panel: a batch with anything in it opens the
 * panel unless silence is on, and an empty inbox always collapses so the next batch also starts
 * collapsed while silence lasts.
 */
export function notchExpansionAfterDecisions(options: {
  readonly silent: boolean;
  readonly count: number;
}): boolean {
  if (options.count === 0) return false;
  return !options.silent;
}

/** The part of `document` the visibility helpers read, so tests can fake it. */
export interface VisibilitySource {
  readonly hidden: boolean
}

/**
 * A timer callback that does nothing while the window is hidden (minimised,
 * on another workspace, or behind a lock screen), so a hidden Hive makes no
 * background requests. The store catches up when the window is shown again.
 */
export const whileVisible = (doc: VisibilitySource, fn: () => void) => () => {
  if (!doc.hidden) fn()
}

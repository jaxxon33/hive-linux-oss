// The browser's Back button and address bar. Hive keeps its own stack of
// screens; one history entry stands in for "somewhere to go back to", so Back
// closes a dialog or goes up a level, and leaves the page only from Home.

/** The thread a link like `/hive/#thread=<id>` names, or null. */
export const linkedThread = (hash: string) => /^#thread=([0-9a-f]{64})$/.exec(hash)?.[1] ?? null

export function followHistory(options: {
  /** Close a dialog or go up a level; false when there is nowhere to go. */
  back: () => boolean
  openThread: (rootId: string) => void
  now: () => { deeper: boolean; rootId: string | null }
}) {
  let armed = false
  // The entry the page opened on, to tell it from one a pasted link adds.
  history.replaceState({ hive: false }, '')

  /** Call after every screen change. */
  function sync() {
    const { deeper, rootId } = options.now()
    const url = location.pathname + (rootId ? `#thread=${rootId}` : '')
    if (deeper && !armed) {
      history.pushState({ hive: true }, '', url)
      armed = true
    } else if (location.pathname + location.hash !== url) history.replaceState(history.state, '', url)
  }

  addEventListener('popstate', () => {
    const linked = linkedThread(location.hash)
    const mark = history.state as { hive?: boolean } | null
    armed = mark?.hive === true
    if (armed || mark === null) {
      // Forward to our own entry, or a link typed or pasted into the address bar.
      if (!mark) history.replaceState({ hive: false }, '')
      if (linked && linked !== options.now().rootId) options.openThread(linked)
      return
    }
    if (options.back()) sync()
    else history.back()
  })
  return sync
}

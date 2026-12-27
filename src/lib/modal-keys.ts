const modalStack: symbol[] = []

export function registerModal(id: symbol): void {
  if (!modalStack.includes(id)) modalStack.push(id)
}

export function unregisterModal(id: symbol): void {
  const idx = modalStack.lastIndexOf(id)
  if (idx >= 0) modalStack.splice(idx, 1)
}

export function isTopModal(id: symbol): boolean {
  return modalStack.length > 0 && modalStack[modalStack.length - 1] === id
}

export function isPlainEscape(e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }): boolean {
  return e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey
}

/** Returns true when a modal dialog should dismiss in response to a keydown event. */
export function shouldCloseModalOnKey(key: string, busy: boolean): boolean {
  return key === 'Escape' && !busy
}

/**
 * Handles capture-phase Escape for the topmost mounted modal.
 * Always stops propagation before App-level window keydown handlers so closing
 * a local modal (such as Screenshot) or hitting Escape while busy (including
 * Composer addBusy via hive.modalBusy) never triggers background navigation.
 */
export function handleModalKeydown(
  e: {
    key: string
    ctrlKey?: boolean
    metaKey?: boolean
    altKey?: boolean
    preventDefault: () => void
    stopImmediatePropagation: () => void
  },
  opts: { id: symbol; busy: boolean; onclose: () => void },
): boolean {
  if (!isPlainEscape(e) || !isTopModal(opts.id)) return false
  e.preventDefault()
  e.stopImmediatePropagation()
  if (!opts.busy) opts.onclose()
  return true
}

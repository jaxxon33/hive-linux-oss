/**
 * Reaching a message means its bottom has appeared in the thread viewport.
 * Keep the furthest reached message when scrolling back up; new replies must be
 * reached separately before the thread can be settled again.
 * (Port of ThreadReadingProgress.swift.)
 */
export class ThreadReadingProgress {
  private reached = new Set<string>()

  reach(ids: Iterable<string>): void {
    for (const id of ids) this.reached.add(id)
  }

  furthest(eventIds: string[]): string | null {
    for (let i = eventIds.length - 1; i >= 0; i--) if (this.reached.has(eventIds[i])) return eventIds[i]
    return null
  }

  /** Messages below the furthest one reached; null when there are none to read. */
  newerBelow(eventIds: string[]): number | null {
    if (eventIds.length === 0) return null
    let furthest = -1
    for (let i = eventIds.length - 1; i >= 0; i--) {
      if (this.reached.has(eventIds[i])) {
        furthest = i
        break
      }
    }
    if (furthest === -1) return eventIds.length
    return eventIds.length - furthest - 1
  }
}

/** Ids whose bottom edge is inside the viewport (bottom in [0, height + 1]). */
export function visibleBottoms(bottoms: Record<string, number>, viewportHeight: number): string[] {
  return Object.entries(bottoms)
    .filter(([, bottom]) => bottom >= 0 && bottom <= viewportHeight + 1)
    .map(([id]) => id)
}

export interface SettleState {
  canSettle: boolean
  /** Text under the Settle button while it is disabled. */
  hint: string | null
}

/**
 * Settle stays disabled until the newest message has been scrolled into view.
 * `newerBelow` is null while the thread has not loaded (or fails to include the
 * thread's last event).
 */
export function settleState(newerBelow: number | null): SettleState {
  if (newerBelow === 0) return { canSettle: true, hint: null }
  return { canSettle: false, hint: newerBelow === null ? 'Loading messages…' : `${newerBelow} newer below` }
}

/**
 * When a thread is opened on an older search hit (or anywhere the newest
 * message is not yet in view), offer "Jump to latest". Show it once the thread
 * has loaded and there are messages below the furthest one reached, or while a
 * search-hit (focused/anchored) window parks the view on an old region; the
 * reader must still reach the newest to unlock Settle (settleState), so the
 * button never bypasses the reading rule.
 */
export function offerJumpToLatest(newerBelow: number | null, focused: boolean): boolean {
  // A search hit parks the viewport on an old region whose window may not even
  // include the newest message, so the reader is never at the newest.
  if (focused) return true
  return newerBelow !== null && newerBelow > 0
}

/** newerBelow as ThreadView computes it: needs the thread's last event loaded. */
export function newerBelowFor(
  progress: ThreadReadingProgress,
  lastEventId: string,
  eventIds: string[],
  loadError: boolean,
): number | null {
  if (loadError || !eventIds.includes(lastEventId)) return null
  return progress.newerBelow(eventIds)
}

/** Settle goes up to the last loaded event, as a bookmark. */
export function settleItem(thread: { rootId: string; lastId: string; lastAt: string }, events: { id: string; createdAt: string }[]) {
  const last = events.length > 0 ? events[events.length - 1] : undefined
  return { rootId: thread.rootId, upTo: last?.id ?? thread.lastId, upToAt: last?.createdAt ?? thread.lastAt }
}

/**
 * Owner request (2026-10-17): a thread opens at the first message they haven't read, so a
 * long thread no longer starts at the top. Read means reached on this device
 * (saved per thread) or before one of their own messages. With nothing known to
 * be read, it opens at the newest message. (Port of ThreadOpenPosition.swift.)
 */
/** The message to scroll to the top of the viewport; at the end of a thread the scroll stops at the bottom. */
export function openPosition(eventIds: string[], lastRead: string | null, ownIds: Set<string>): string | null {
  if (eventIds.length === 0) return null
  let read = lastRead === null ? -1 : eventIds.indexOf(lastRead)
  for (let i = eventIds.length - 1; i > read; i--) {
    if (ownIds.has(eventIds[i])) {
      read = i
      break
    }
  }
  if (read === -1 || read + 1 >= eventIds.length) return eventIds[eventIds.length - 1]
  return eventIds[read + 1]
}

const lastReadKey = (rootId: string) => `hive.lastRead.${rootId}`

function storage(): Storage | null {
  return typeof localStorage === 'undefined' ? null : localStorage
}

export function loadLastRead(rootId: string): string | null {
  return storage()?.getItem(lastReadKey(rootId)) ?? null
}

/** Only moves forward, so reopening at an older position never loses progress. */
export function saveLastRead(rootId: string, eventIds: string[], furthest: string, focused = false): void {
  const store = storage()
  if (!store || focused) return
  const saved = store.getItem(lastReadKey(rootId))
  // Move the bookmark only within a page that can still compare both ends:
  // block an equal-or-backward move, and let a normal page advance freely when
  // the saved message has scrolled off the top (so a reopen still lands on the
  // first unread, not the newest). The caller suppresses focused/anchored windows.
  if (saved !== null && eventIds.includes(saved) && eventIds.indexOf(saved) >= eventIds.indexOf(furthest)) return
  store.setItem(lastReadKey(rootId), furthest)
}

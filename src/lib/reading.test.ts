import { describe, expect, it } from 'vitest'
import {
  ThreadReadingProgress,
  loadLastRead,
  newerBelowFor,
  offerJumpToLatest,
  openPosition,
  saveLastRead,
  settleItem,
  settleState,
  visibleBottoms,
} from './reading'

const ids = ['a', 'b', 'c', 'd']

describe('ThreadReadingProgress', () => {
  it('counts every message as unread before anything is reached', () => {
    expect(new ThreadReadingProgress().newerBelow(ids)).toBe(4)
  })
  it('has nothing to read in an empty thread', () => {
    expect(new ThreadReadingProgress().newerBelow([])).toBeNull()
  })
  it('counts the messages below the furthest one reached', () => {
    const p = new ThreadReadingProgress()
    p.reach(['a', 'b'])
    expect(p.newerBelow(ids)).toBe(2)
    p.reach(['d'])
    expect(p.newerBelow(ids)).toBe(0)
  })
  it('keeps the furthest reached message when scrolling back up', () => {
    const p = new ThreadReadingProgress()
    p.reach(['a', 'b', 'c', 'd'])
    p.reach(['a']) // scrolled back up
    expect(p.newerBelow(ids)).toBe(0)
  })
  it('requires a new reply to be reached separately', () => {
    const p = new ThreadReadingProgress()
    p.reach(ids)
    expect(p.newerBelow([...ids, 'e'])).toBe(1)
    p.reach(['e'])
    expect(p.newerBelow([...ids, 'e'])).toBe(0)
  })
})

describe('visibleBottoms', () => {
  it('reaches a message once its bottom is inside the viewport', () => {
    expect(visibleBottoms({ a: 120, b: 600, c: 601, d: 900, e: -5 }, 600).sort()).toEqual(['a', 'b', 'c'])
  })
})

describe('Settle rule', () => {
  it('stays disabled with "N newer below" until the newest message has been reached', () => {
    expect(settleState(3)).toEqual({ canSettle: false, hint: '3 newer below' })
    expect(settleState(1)).toEqual({ canSettle: false, hint: '1 newer below' })
    expect(settleState(0)).toEqual({ canSettle: true, hint: null })
  })
  it('stays disabled while the thread is loading', () => {
    expect(settleState(null)).toEqual({ canSettle: false, hint: 'Loading messages…' })
  })
  it('needs the thread last event in the loaded events and no load error', () => {
    const p = new ThreadReadingProgress()
    p.reach(ids)
    expect(newerBelowFor(p, 'd', ids, false)).toBe(0)
    expect(newerBelowFor(p, 'zzz', ids, false)).toBeNull()
    expect(newerBelowFor(p, 'd', ids, true)).toBeNull()
  })
  it('a reply arriving after reading disables Settle again', () => {
    const p = new ThreadReadingProgress()
    p.reach(ids)
    const more = [...ids, 'e']
    expect(settleState(newerBelowFor(p, 'e', more, false)).canSettle).toBe(false)
  })
  it('settles up to the last loaded event, not the thread summary', () => {
    const thread = { rootId: 'r', lastId: 'summary-last', lastAt: '2026-01-01T00:00:00Z' }
    const events = [
      { id: 'a', createdAt: '2026-01-01T00:00:01Z' },
      { id: 'b', createdAt: '2026-01-01T00:00:02Z' },
    ]
    expect(settleItem(thread, events)).toEqual({ rootId: 'r', upTo: 'b', upToAt: '2026-01-01T00:00:02Z' })
    expect(settleItem(thread, [])).toEqual({ rootId: 'r', upTo: 'summary-last', upToAt: '2026-01-01T00:00:00Z' })
  })
})

describe('offerJumpToLatest', () => {
  it('offers the jump when messages sit below the furthest reached', () => {
    expect(offerJumpToLatest(3, false)).toBe(true)
    expect(offerJumpToLatest(1, false)).toBe(true)
    // A search-hit window shows the jump even though its newest is off-screen.
    expect(offerJumpToLatest(null, true)).toBe(true)
  })
  it('hides the jump at the newest message and while loading', () => {
    expect(offerJumpToLatest(0, false)).toBe(false)
    expect(offerJumpToLatest(null, false)).toBe(false)
  })
})

describe('openPosition', () => {
  const thread = ['root', 'a', 'mine', 'b', 'c']
  it('has nowhere to open in an empty thread', () => {
    expect(openPosition([], null, new Set())).toBeNull()
  })
  it('opens at the newest message when nothing is known to be read', () => {
    expect(openPosition(thread, null, new Set())).toBe('c')
    expect(openPosition(thread, 'gone', new Set())).toBe('c')
  })
  it('opens just below the last message read', () => {
    expect(openPosition(thread, 'a', new Set())).toBe('mine')
    expect(openPosition(thread, 'c', new Set())).toBe('c')
  })
  it("counts the owner's own message as read up to there", () => {
    expect(openPosition(thread, 'a', new Set(['mine']))).toBe('b')
    expect(openPosition(thread, null, new Set(['mine']))).toBe('b')
    expect(openPosition(thread, 'b', new Set(['mine']))).toBe('c')
  })
})

describe('last read message', () => {
  const values = new Map<string, string>()
  globalThis.localStorage = {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => void values.set(k, v),
  } as Storage
  it('keeps the bookmark on an anchored search-hit window, so reopen lands on the first unread', () => {
    // Read through 450 of 501 (bookmark at d450). Opening a hit in an old window
    // [e1,e2,e3] that excludes d450 must NOT move the bookmark, so a normal
    // reopen still lands on the first unread, d451.
    const long = ['d450', 'd451']
    saveLastRead('hit-thread', long, 'd450')
    expect(loadLastRead('hit-thread')).toBe('d450')
    const win = ['e1', 'e2', 'e3'] // anchored page around an old hit; no d450
    saveLastRead('hit-thread', win, 'e3', true) // focused/anchored → suppressed
    expect(loadLastRead('hit-thread')).toBe('d450')
    expect(openPosition(long, loadLastRead('hit-thread'), new Set())).toBe('d451')
  })
  it('advances a normal page even when the saved message has scrolled off the top', () => {
    // Stuck-cursor regression: bookmark at m101; a normal page loads m302–m501
    // and the reader reaches m501. The bookmark must advance to m501 (not stick),
    // so a reopen lands on the first unread m502 — not the newest m503.
    const ids = Array.from({ length: 200 }, (_, i) => `m${i + 302}`) // m302..m501
    saveLastRead('advance-thread', ['m101'], 'm101')
    saveLastRead('advance-thread', ids, 'm501')
    expect(loadLastRead('advance-thread')).toBe('m501')
    const withNew = [...ids, 'm502', 'm503']
    expect(openPosition(withNew, loadLastRead('advance-thread'), new Set())).toBe('m502')
  })
  it('ignores a backward move within the same page', () => {
    saveLastRead('back-thread', ['a', 'b', 'c'], 'c')
    saveLastRead('back-thread', ['a', 'b', 'c'], 'a') // same page, backward
    expect(loadLastRead('back-thread')).toBe('c')
  })
  it('is kept per thread and only moves forward', () => {
    expect(loadLastRead('one')).toBeNull()
    saveLastRead('one', thread(), 'b')
    expect(loadLastRead('one')).toBe('b')
    saveLastRead('one', thread(), 'a')
    expect(loadLastRead('one')).toBe('b')
    saveLastRead('one', thread(), 'c')
    expect(loadLastRead('one')).toBe('c')
    expect(loadLastRead('two')).toBeNull()
  })
  function thread() {
    return ['root', 'a', 'b', 'c']
  }
})

describe('furthest reached', () => {
  it('is the latest reached message in thread order', () => {
    const p = new ThreadReadingProgress()
    expect(p.furthest(['a', 'b'])).toBeNull()
    p.reach(['b', 'a'])
    expect(p.furthest(['a', 'b', 'c'])).toBe('b')
  })
})

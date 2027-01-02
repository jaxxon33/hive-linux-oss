import { afterEach, describe, expect, it, vi } from 'vitest'
import { cardStatus, columnsThatFit, firstShowing, HeldOrder, HOLD_GRACE_MS, leadAfter, nextWithThreads, pageTarget, rangeLabel, scheduleHoldGrace, splitOpen } from './carousel'
import type { TriageChannel, TriageThread } from './types'

describe('project carousel', () => {
  it('fits whole columns, at least one and never more than there are projects', () => {
    expect(columnsThatFit(360, 300, 12, 6)).toBe(1)
    expect(columnsThatFit(611, 300, 12, 6)).toBe(1)
    expect(columnsThatFit(612, 300, 12, 6)).toBe(2)
    expect(columnsThatFit(1224, 300, 12, 6)).toBe(3)
    expect(columnsThatFit(2560, 300, 12, 2)).toBe(2)
    expect(columnsThatFit(200, 300, 12, 0)).toBe(1)
  })

  it('says which projects are on screen', () => {
    expect(rangeLabel(0, 3, 6)).toBe('1–3 of 6')
    expect(rangeLabel(4, 3, 6)).toBe('5–6 of 6')
    expect(rangeLabel(1, 1, 6)).toBe('2 of 6')
    expect(rangeLabel(0, 1, 1)).toBe('1 of 1')
  })

  it('moves a page at a time and stops at the ends', () => {
    expect(pageTarget(0, 3, 7, 1)).toBe(3)
    expect(pageTarget(3, 3, 7, 1)).toBe(4)
    expect(pageTarget(4, 3, 7, 1)).toBe(4)
    expect(pageTarget(4, 3, 7, -1)).toBe(1)
    expect(pageTarget(1, 3, 7, -1)).toBe(0)
    expect(pageTarget(0, 3, 2, 1)).toBe(0)
  })

  it('stays with the project being read when activity reorders them', () => {
    expect(leadAfter(['a', 'b', 'c'], ['c', 'a', 'b'], 'b', true)).toBe('b')
    // A phone shows one project: never swap it for a newer one.
    expect(leadAfter(['a', 'b', 'c'], ['c', 'a', 'b'], 'a', false)).toBe('a')
    // Several columns at the start keep the newest project first.
    expect(leadAfter(['a', 'b', 'c'], ['c', 'a', 'b'], 'a', true)).toBe('c')
  })

  it('moves to the nearest neighbour when the project closes', () => {
    expect(leadAfter(['a', 'b', 'c'], ['a', 'c'], 'b', false)).toBe('c')
    expect(leadAfter(['a', 'b', 'c'], ['a', 'b'], 'c', false)).toBe('b')
    expect(leadAfter(['a'], [], 'a', false)).toBeNull()
    expect(leadAfter([], ['x', 'y'], null, false)).toBe('x')
    expect(leadAfter(['a'], ['x'], 'a', false)).toBe('x')
  })

  it('moves nothing while home is in front', () => {
    const order = new HeldOrder()
    const place = (live: string[], holding = true) => order.place(live, (id) => id, 'projects', holding)
    expect(place(['a', 'b', 'c'], false)).toEqual(['a', 'b', 'c'])
    expect(place(['b', 'a', 'c'], false)).toEqual(['b', 'a', 'c'])
    expect(place(['b', 'a', 'c'])).toEqual(['b', 'a', 'c'])
    expect(place(['c', 'b', 'a'])).toEqual(['b', 'a', 'c'])
    // Newcomers join at the end, in the order they came.
    expect(place(['d', 'c', 'b', 'a'])).toEqual(['b', 'a', 'c', 'd'])
    expect(place(['e', 'd', 'c', 'b', 'a'])).toEqual(['b', 'a', 'c', 'd', 'e'])
    // A closed one keeps its place, as last seen; the others stay up to date.
    expect(place(['e', 'd', 'c', 'b'])).toEqual(['b', 'a', 'c', 'd', 'e'])
    const card = (id: string, text: string) => ({ id, text })
    const cards = (live: { id: string; text: string }[]) => order.place(live, (c) => c.id, 'threads-a', true)
    cards([card('x', 'one'), card('y', 'one')])
    expect(cards([card('y', 'two')])).toEqual([card('x', 'one'), card('y', 'two')])
    // Away and back: newest first again.
    expect(place(['e', 'd', 'c', 'b'], false)).toEqual(['e', 'd', 'c', 'b'])
    expect(place(['c', 'e', 'd', 'b'])).toEqual(['c', 'e', 'd', 'b'])
  })

  it('keeps the selected project on screen, moving no further than needed', () => {
    expect(firstShowing(-1, 2, 4)).toBe(2)
    expect(firstShowing(3, 0, 4)).toBe(0)
    expect(firstShowing(4, 0, 4)).toBe(1)
    expect(firstShowing(1, 2, 4)).toBe(1)
  })

  it('skips projects with no threads to select', () => {
    expect(nextWithThreads([2, 0, 0, 1], 0, 1)).toBe(3)
    expect(nextWithThreads([2, 0, 0, 1], 3, -1)).toBe(0)
    expect(nextWithThreads([2, 0], 0, 1)).toBeNull()
    expect(nextWithThreads([0, 0, 1], -1, 1)).toBe(2)
  })

  it('keeps every project in exactly one place', () => {
    const channels = ['a', 'b', 'c'].map((channelId) => ({ channelId }) as TriageChannel)
    const { open, closed } = splitOpen(channels, (c) => c.channelId !== 'b')
    expect(open.map((c) => c.channelId)).toEqual(['a', 'c'])
    expect(closed.map((c) => c.channelId)).toEqual(['b'])
  })

  it('names the state of each card', () => {
    const now = Date.parse('2026-12-16T00:00:00Z')
    const label = (t: Partial<TriageThread>) => cardStatus(t as TriageThread, now).label
    expect(label({ status: 'needs_you', reportKind: 'question' })).toBe('Question')
    expect(label({ status: 'needs_you', reportKind: 'review' })).toBe('Review')
    expect(label({ status: 'needs_you', reportKind: 'done' })).toBe('Done')
    expect(label({ status: 'needs_you', reportKind: 'done', followUp: '2026-12-15T00:00:00Z' })).toBe('Follow up')
    expect(label({ status: 'needs_you', reportKind: 'done', followUp: '2026-12-17T00:00:00Z' })).toBe('Done')
    expect(label({ status: 'needs_you' })).toBe('Needs you')
    expect(label({ status: 'in_flight' })).toBe('Waiting')
    expect(label({ status: 'in_flight', waiting: { since: '', due: '', overdue: true, source: 'heuristic' } })).toBe('Waiting too long')
  })

  describe('hold grace period', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('starts unheld on return to home so reloads within 2s can reorder, then holds after 2s', () => {
      vi.useFakeTimers()
      const order = new HeldOrder()
      const place = (live: string[], holding: boolean) => order.place(live, (id) => id, 'projects', holding)
      let steady = true

      const cancel = scheduleHoldGrace(true, (value) => { steady = value })
      expect(steady).toBe(false)
      expect(place(['a', 'b'], steady)).toEqual(['a', 'b'])

      // A reload arrives before HOLD_GRACE_MS: newest project moves to the front.
      vi.advanceTimersByTime(HOLD_GRACE_MS - 1)
      expect(steady).toBe(false)
      expect(place(['b', 'a'], steady)).toEqual(['b', 'a'])

      // Once 2s elapse, order locks in place.
      vi.advanceTimersByTime(1)
      expect(steady).toBe(true)
      expect(place(['b', 'a'], steady)).toEqual(['b', 'a'])
      expect(place(['a', 'b'], steady)).toEqual(['b', 'a'])
      cancel?.()
    })

    it('cancels the pending hold timer when leaving home or losing focus', () => {
      vi.useFakeTimers()
      let steady = false
      const cancel = scheduleHoldGrace(true, (value) => { steady = value })
      expect(steady).toBe(false)
      vi.advanceTimersByTime(HOLD_GRACE_MS / 2)
      cancel?.()
      scheduleHoldGrace(false, (value) => { steady = value })
      vi.advanceTimersByTime(HOLD_GRACE_MS * 2)
      expect(steady).toBe(false)
    })
  })
})

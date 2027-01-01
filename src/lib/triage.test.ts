import { describe, expect, it } from 'vitest'
import {
  channelStats,
  filterIncludes,
  isFresh,
  isLive,
  nextThread,
  deckQueue,
  deckResolve,
  deckDrop,
  deckPlace,
  deckReadOnlyBanner,
  deckReadOnlyError,
  deckEndLabel,
  sortChannels,
  threadBadge,
  threadReadOnlyBanner,
  threadStatusLine,
  threadsIn,
  localInputValue,
  snoozeTimeSuggestion,
  snoozeUntilIso,
  canWake,
} from './triage'
import type { TriageChannel, TriagePayload, TriageThread } from './types'

const NOW = Date.parse('2026-10-04T12:00:00Z')
const ago = (hours: number) => new Date(NOW - hours * 3600_000).toISOString()

function thread(over: Partial<TriageThread>): TriageThread {
  return {
    rootId: 'r' + Math.random().toString(16).slice(2),
    channelId: 'c1',
    channelName: 'alpha',
    channelType: 'stream',
    rootAt: ago(10),
    rootSnippet: 'root',
    lastId: 'l',
    lastAt: ago(1),
    lastLabel: 'Bee',
    lastSnippet: 'last',
    status: 'needs_you',
    count: 3,
    ...over,
  }
}

function channel(name: string, type = 'stream'): TriageChannel {
  return {
    channelId: name,
    channelName: name,
    channelType: type,
    status: 'settled',
    counts: { needs_you: 0, in_flight: 0, snoozed: 0, settled: 0 },
    lastAt: ago(1),
  }
}

const payload = (threads: TriageThread[]): TriagePayload => ({
  revision: 1,
  generatedAt: ago(0),
  needsYou: 0,
  counts: { decisions: 0, done: 0, unclassified: 0, waiting: 0, seedsDue: 0 },
  threads,
  channels: [],
})

describe('freshness', () => {
  it('asks are always fresh; recent activity is fresh; old backlog is not', () => {
    expect(isFresh(thread({ reportKind: 'question', lastAt: ago(500) }), NOW)).toBe(true)
    expect(isFresh(thread({ reportKind: 'review', lastAt: ago(500) }), NOW)).toBe(true)
    expect(isFresh(thread({ lastAt: ago(47) }), NOW)).toBe(true)
    expect(isFresh(thread({ lastAt: ago(49) }), NOW)).toBe(false)
  })
  it('a due follow-up is fresh, a future one is not', () => {
    expect(isFresh(thread({ lastAt: ago(500), followUp: ago(1) }), NOW)).toBe(true)
    expect(isFresh(thread({ lastAt: ago(500), followUp: new Date(NOW + 3600_000).toISOString() }), NOW)).toBe(false)
  })
})

describe('isLive', () => {
  it('every unsettled, unsnoozed thread shows, however old', () => {
    expect(isLive(thread({ lastAt: ago(100) }))).toBe(true)
    expect(isLive(thread({ status: 'in_flight', lastAt: ago(300) }))).toBe(true)
    expect(isLive(thread({ status: 'settled', lastAt: ago(1) }))).toBe(false)
    expect(isLive(thread({ status: 'snoozed', lastAt: ago(1) }))).toBe(false)
  })
})

describe('channel ordering and stats', () => {
  it('puts the latest activity first, then names A-Z for ties (hive-apple #9)', () => {
    const at = (name: string, minutes: number, type = 'stream') => ({ ...channel(name, type), lastAt: ago(minutes) })
    const sorted = sortChannels([at('zed', 50), at('bob', 5, 'dm'), at('Alpha', 50), at('beta', 1)])
    expect(sorted.map((c) => c.channelName)).toEqual(['beta', 'bob', 'Alpha', 'zed'])
  })
  it('counts fresh vs backlog needs-you threads per channel', () => {
    const p = payload([
      thread({ lastAt: ago(1) }),
      thread({ lastAt: ago(100) }),
      thread({ lastAt: ago(100), reportKind: 'question' }),
      thread({ channelId: 'other' }),
      thread({ status: 'in_flight' }),
    ])
    expect(channelStats(p, 'c1', NOW)).toEqual({ fresh: 2, backlog: 1 })
  })
  it('lists open threads of a channel by latest activity first', () => {
    const a = thread({ rootId: 'a', rootAt: ago(9), lastAt: ago(1) })
    const b = thread({ rootId: 'b', rootAt: ago(5), lastAt: ago(4) })
    const old = thread({ rootId: 'c', lastAt: ago(300) })
    const done = thread({ rootId: 'd', status: 'settled' })
    expect(threadsIn(payload([b, old, done, a]), 'c1', NOW).map((t) => t.rootId)).toEqual(['a', 'b', 'c'])
  })
})

describe('nextThread', () => {
  const ask = thread({ rootId: 'ask', reportKind: 'question' })
  const plain = thread({ rootId: 'plain' })
  const done = thread({ rootId: 'done', reportKind: 'done' })
  const flight = thread({ rootId: 'flight', status: 'in_flight' })
  const p = payload([done, plain, flight, ask])

  it('walks asks, then other needs, then done reports, and wraps', () => {
    expect(nextThread(p, null)?.rootId).toBe('ask')
    expect(nextThread(p, ask)?.rootId).toBe('plain')
    expect(nextThread(p, plain)?.rootId).toBe('done')
    expect(nextThread(p, done)?.rootId).toBe('ask')
  })
  it('returns null when nothing needs the owner', () => {
    expect(nextThread(payload([flight]), null)).toBeNull()
    expect(nextThread(null, null)).toBeNull()
  })
  it('starts from the top of the project when the current thread is no longer in the list', () => {
    expect(nextThread(p, { rootId: 'gone', channelId: 'c1' })?.rootId).toBe('ask')
  })
  it('stays inside the current project and returns null when it is clear', () => {
    const other = thread({ rootId: 'other', channelId: 'c2', reportKind: 'question' })
    const both = payload([other, done, plain, ask])
    expect(nextThread(both, null)?.rootId).toBe('other')
    expect(nextThread(both, done)?.rootId).toBe('ask')
    expect(nextThread(both, other)).toBeNull()
    expect(nextThread(payload([ask, other]), ask)).toBeNull()
  })
})

describe('counts filters', () => {
  it('match the Apple definitions', () => {
    const ask = thread({ reportKind: 'question' })
    const done = thread({ reportKind: 'done' })
    const waiting = thread({ status: 'in_flight', waiting: { since: '', due: '', overdue: true, source: 'heuristic' } })
    const sug = thread({ proposal: { id: 'p', verdict: 'settle', reason: 'ok', stale: false } })
    const stale = thread({ proposal: { id: 'p', verdict: 'settle', reason: 'ok', stale: true } })
    expect(filterIncludes('needsYou', ask)).toBe(true)
    expect(filterIncludes('decisions', ask)).toBe(true)
    expect(filterIncludes('decisions', done)).toBe(false)
    expect(filterIncludes('done', done)).toBe(true)
    expect(filterIncludes('waiting', waiting)).toBe(true)
    expect(filterIncludes('waiting', ask)).toBe(false)
    expect(filterIncludes('suggestions', sug)).toBe(true)
    expect(filterIncludes('suggestions', stale)).toBe(false)
    const blocked = thread({ proposal: { id: 'p', verdict: 'settle', reason: 'ok', stale: false, blocked: true } })
    expect(filterIncludes('suggestions', blocked)).toBe(false)
  })
})

describe('labels', () => {
  it('badges and status line', () => {
    expect(threadBadge(thread({ reportKind: 'done' }), NOW)).toBe('done')
    expect(threadBadge(thread({ status: 'in_flight', lastAt: ago(3) }), NOW)).toBe('3h ago')
    expect(threadStatusLine(thread({ reportKind: 'question', count: 4 }))).toBe('Needs you · question · 4 messages')
  })
})

describe('snooze Set time', () => {
  it('suggests three hours ahead on the hour, in local time', () => {
    expect(snoozeTimeSuggestion(new Date(2026, 9, 17, 16, 42))).toBe('2026-10-17T19:00')
    expect(snoozeTimeSuggestion(new Date(2026, 9, 17, 22, 5))).toBe('2026-10-18T01:00')
  })
  it('turns the picked local time into an ISO instant', () => {
    const now = new Date(2026, 9, 17, 16, 0).getTime()
    const picked = new Date(2026, 9, 20, 9, 30)
    expect(snoozeUntilIso(localInputValue(picked), now)).toBe(picked.toISOString())
  })
  it('refuses empty, invalid and past times', () => {
    const now = new Date(2026, 9, 17, 16, 0).getTime()
    expect(snoozeUntilIso('', now)).toBeNull()
    expect(snoozeUntilIso('later', now)).toBeNull()
    expect(snoozeUntilIso('2026-10-17T15:59', now)).toBeNull()
    expect(snoozeUntilIso('2026-10-17T16:01', now)).toBeNull()
    expect(snoozeUntilIso('2026-10-17T16:02', now)).not.toBeNull()
  })
})

describe('canWake', () => {
  it('allows waking snoozed, settled, and out-of-triage settled threads', () => {
    expect(canWake('snoozed')).toBe(true)
    expect(canWake('settled')).toBe(true)
    expect(canWake(undefined)).toBe(true)
    expect(canWake(null)).toBe(true)
    expect(canWake('needs_you')).toBe(false)
    expect(canWake('in_flight')).toBe(false)
  })
})


describe('deck queue', () => {
  const home = { kind: 'home' as const }
  const ask = thread({ rootId: 'ask', reportKind: 'question' })
  const plain = thread({ rootId: 'plain' })
  const done = thread({ rootId: 'done', reportKind: 'done' })
  const flight = thread({ rootId: 'flight', status: 'in_flight' })
  const other = thread({ rootId: 'other', channelId: 'c2', reportKind: 'question' })
  const threads = [done, plain, flight, other, ask]

  it('orders asks, other needs, then done reports, for home and one project', () => {
    expect(deckQueue(threads, home).rootIds).toEqual(['other', 'ask', 'plain', 'done'])
    expect(deckQueue(threads, { kind: 'project', channelId: 'c1' }).rootIds).toEqual(['ask', 'plain', 'done'])
    expect(deckQueue(threads, { kind: 'project', channelId: 'c2' }).rootIds).toEqual(['other'])
    expect(nextThread(payload(threads), null)?.rootId).toBe('other')
  })

  it('skips once through the queue and does not wrap', () => {
    let q = deckQueue(threads, home)
    const seen: string[] = []
    for (let i = 0; i < 8; i++) {
      const place = deckPlace(q, threads, home)
      if (place.kind === 'end') break
      seen.push(place.rootId)
      q = deckDrop(q, threads, home, place.rootId)
    }
    expect(seen).toEqual(['other', 'ask', 'plain', 'done'])
    expect(deckPlace(q, threads, home)).toEqual({ kind: 'end', end: { kind: 'pending', count: 4 } })
    expect(deckEndLabel({ kind: 'pending', count: 4 })).toBe('End of review, 4 left pending')
  })

  it('skips a card that left needs-you when reached, without skipping the next one', () => {
    const live = threads.map((t) => (t.rootId === 'plain' ? { ...t, status: 'settled' as const } : t))
    let q = deckQueue(threads, home)
    expect(deckPlace(q, live, home)).toEqual({ kind: 'card', rootId: 'other' })
    q = deckDrop(q, live, home, 'other')
    expect(deckPlace(q, live, home)).toEqual({ kind: 'card', rootId: 'ask' })
    q = deckDrop(q, live, home, 'ask')
    expect(deckPlace(q, live, home)).toEqual({ kind: 'card', rootId: 'done' })
  })

  it('does not drop the following card when the snoozed card has already left needs-you', () => {
    const live = threads.map((t) => (t.rootId === 'other' ? { ...t, status: 'snoozed' as const } : t))
    const q = deckDrop(deckQueue(threads, home), live, home, 'other')
    expect(deckPlace(q, live, home)).toEqual({ kind: 'card', rootId: 'ask' })
  })

  it('ends all clear only when nothing in that scope still needs you', () => {
    const live = threads.map((t) => (t.channelId === 'c1' ? { ...t, status: 'snoozed' as const } : t))
    const project = { kind: 'project' as const, channelId: 'c1' }
    const q = deckResolve(deckQueue(threads, project), live, project)
    expect(deckPlace(q, live, project)).toEqual({ kind: 'end', end: { kind: 'all-clear' } })
    expect(deckEndLabel({ kind: 'all-clear' })).toBe('All clear')
    expect(deckPlace(deckQueue(threads, home), live, home)).toEqual({ kind: 'card', rootId: 'other' })
  })
})

describe('read-only banners', () => {
  it('distinguishes offline saved inbox, view-only paired device, and unpaired device on Deck', () => {
    expect(deckReadOnlyBanner({ inboxSavedAt: 123, device: { paired: true, scope: 'view' } })).toBe(
      'Connect to the server to settle and snooze.',
    )
    expect(deckReadOnlyBanner({ inboxSavedAt: null, device: { paired: true, scope: 'view' } })).toBe(
      'This device is view-only.',
    )
    expect(deckReadOnlyBanner({ inboxSavedAt: null, device: { paired: false } })).toBe(
      'Connect this device in Settings (pair it, or save your signing identity) to snooze.',
    )
    expect(deckReadOnlyBanner({ inboxSavedAt: null, device: null })).toBe(
      'Connect this device in Settings (pair it, or save your signing identity) to snooze.',
    )
  })

  it('distinguishes offline saved inbox, view-only paired device, and unpaired device for Deck snooze error', () => {
    expect(deckReadOnlyError({ inboxSavedAt: 123, device: { paired: true, scope: 'triage' } })).toBe(
      'Connect to the server to make changes.',
    )
    expect(deckReadOnlyError({ inboxSavedAt: null, device: { paired: true, scope: 'view' } })).toBe(
      'This device is view-only.',
    )
    expect(deckReadOnlyError({ inboxSavedAt: null, device: { paired: false } })).toBe(
      'Connect this device in Settings to snooze.',
    )
  })

  it('distinguishes offline saved inbox, view-only paired device, and unpaired device on Thread', () => {
    expect(threadReadOnlyBanner({ inboxSavedAt: 123, device: { paired: true, scope: 'view' } })).toBe(
      'Settle and snooze return when the server answers.',
    )
    expect(threadReadOnlyBanner({ inboxSavedAt: null, device: { paired: true, scope: 'view' } })).toBe(
      'This device is view-only.',
    )
    expect(threadReadOnlyBanner({ inboxSavedAt: null, device: { paired: false } })).toBe(
      'Connect this device in Settings (pair it, or save your signing identity) to settle and snooze.',
    )
  })
})

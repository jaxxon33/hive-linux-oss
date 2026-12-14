import { describe, expect, it } from 'vitest'
import { groupSearchHits, newestPerThread } from './search'
import type { SearchHit } from './types'

function hit(over: Partial<SearchHit>): SearchHit {
  return {
    eventId: 'e1',
    rootId: 'r1',
    channelId: 'c1',
    channelName: 'alpha',
    label: 'Bee',
    createdAt: '2026-10-14T00:00:00Z',
    snippet: 'hello',
    ...over,
  }
}

describe('groupSearchHits', () => {
  it('keeps project order and groups a thread search into one list', () => {
    const hits = [
      hit({ eventId: 'a', channelName: 'alpha' }),
      hit({ eventId: 'b', channelName: 'beta' }),
      hit({ eventId: 'c', channelName: 'alpha' }),
    ]
    expect(groupSearchHits(hits, false).map((g) => [g.name, g.hits.map((h) => h.eventId)])).toEqual([
      ['alpha', ['a', 'c']],
      ['beta', ['b']],
    ])
    expect(groupSearchHits(hits, true)).toEqual([{ name: 'Messages', hits }])
  })
})

describe('newestPerThread', () => {
  it('shows one newest match per thread, newest thread first', () => {
    const hits = [
      hit({ eventId: 'a1', rootId: 'A', channelName: 'general', createdAt: '2026-11-01T10:00:00Z' }),
      hit({ eventId: 'b1', rootId: 'B', channelName: 'buzz-ui', createdAt: '2026-11-10T09:00:00Z' }),
      hit({ eventId: 'a2', rootId: 'A', channelName: 'general', createdAt: '2026-11-05T10:00:00Z' }),
      hit({ eventId: 'c1', rootId: 'C', channelName: 'general', createdAt: '2026-11-09T10:00:00Z' }),
    ]
    expect(newestPerThread(hits).map((h) => h.eventId)).toEqual(['b1', 'c1', 'a2'])
  })
  it('keeps server order on equal times', () => {
    const at = '2026-11-10T09:00:00Z'
    const rows = newestPerThread([
      hit({ eventId: 'x', rootId: 'X', channelName: 'a', createdAt: at }),
      hit({ eventId: 'y', rootId: 'Y', channelName: 'b', createdAt: at }),
    ])
    expect(rows.map((h) => h.eventId)).toEqual(['x', 'y'])
  })
})

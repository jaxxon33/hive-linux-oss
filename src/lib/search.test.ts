import { describe, expect, it } from 'vitest'
import { groupSearchHits } from './search'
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

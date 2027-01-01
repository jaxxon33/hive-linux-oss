import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSearchController, groupSearchHits, newestPerThread } from './search'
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

afterEach(() => {
  vi.useRealTimers()
})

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

describe('createSearchController', () => {
  it('debounces typing and runs immediately on Enter submit without duplicating the request', async () => {
    vi.useFakeTimers()
    const calls: string[] = []
    let hits: SearchHit[] = []
    let searching = false
    let error: string | null = null
    const sample = [hit({ eventId: 'm1', snippet: 'match' })]

    const ctrl = createSearchController({
      search: async (text) => {
        calls.push(text)
        return sample
      },
      formatError: (e) => String(e),
      onHits: (items) => (hits = items),
      onSearching: (value) => (searching = value),
      onError: (value) => (error = value),
    })

    ctrl.schedule('  alpha  ')
    expect(searching).toBe(true)
    expect(calls).toEqual([])

    // Submitting before the debounce fires executes immediately and cancels the timer.
    ctrl.submit('  alpha  ')
    await vi.runAllTimersAsync()
    expect(calls).toEqual(['alpha'])
    expect(hits).toEqual(sample)
    expect(searching).toBe(false)
    expect(error).toBeNull()
  })

  it('ignores queries shorter than two characters on both input and submit', async () => {
    vi.useFakeTimers()
    const search = vi.fn(async () => [hit({})])
    let hits: SearchHit[] = [hit({})]
    let searching = true
    let error: string | null = 'old error'

    const ctrl = createSearchController({
      search,
      formatError: (e) => String(e),
      onHits: (items) => (hits = items),
      onSearching: (value) => (searching = value),
      onError: (value) => (error = value),
    })

    ctrl.submit(' a ')
    await vi.runAllTimersAsync()
    expect(search).not.toHaveBeenCalled()
    expect(hits).toEqual([])
    expect(searching).toBe(false)
    expect(error).toBeNull()
  })

  it('retries cleanly on submit after an error', async () => {
    let attempt = 0
    let hits: SearchHit[] = []
    let searching = false
    let error: string | null = null

    const ctrl = createSearchController({
      search: async () => {
        if (++attempt === 1) throw new Error('offline')
        return [hit({ eventId: 'ok' })]
      },
      formatError: (e) => (e instanceof Error ? e.message : String(e)),
      onHits: (items) => (hits = items),
      onSearching: (value) => (searching = value),
      onError: (value) => (error = value),
    })

    ctrl.submit('retry')
    await Promise.resolve()
    await Promise.resolve()
    expect(error).toBe('offline')
    expect(hits).toEqual([])
    expect(searching).toBe(false)

    ctrl.submit('retry')
    await Promise.resolve()
    await Promise.resolve()
    expect(error).toBeNull()
    expect(hits.map((h) => h.eventId)).toEqual(['ok'])
    expect(searching).toBe(false)
  })

  it('drops stale responses superseded by a newer submit or cancel', async () => {
    let resolveFirst!: (items: SearchHit[]) => void
    let resolveSecond!: (items: SearchHit[]) => void
    let resolveThird!: (items: SearchHit[]) => void
    const first = new Promise<SearchHit[]>((r) => (resolveFirst = r))
    const second = new Promise<SearchHit[]>((r) => (resolveSecond = r))
    const third = new Promise<SearchHit[]>((r) => (resolveThird = r))
    let call = 0
    let hits: SearchHit[] = []
    let searching = false
    let error: string | null = null

    const ctrl = createSearchController({
      search: () => (++call === 1 ? first : call === 2 ? second : third),
      formatError: (e) => String(e),
      onHits: (items) => (hits = items),
      onSearching: (value) => (searching = value),
      onError: (value) => (error = value),
    })

    ctrl.submit('alpha')
    ctrl.submit('beta')
    resolveSecond([hit({ eventId: 'new' })])
    await second
    await Promise.resolve()
    expect(hits.map((h) => h.eventId)).toEqual(['new'])
    expect(searching).toBe(false)

    // Late resolution from the superseded query must not overwrite the newer result.
    resolveFirst([hit({ eventId: 'stale' })])
    await first
    await Promise.resolve()
    expect(hits.map((h) => h.eventId)).toEqual(['new'])
    expect(error).toBeNull()

    // Cancelling drops an in-flight query so it cannot update state after unmount.
    ctrl.submit('gamma')
    ctrl.cancel()
    resolveThird([hit({ eventId: 'cancelled' })])
    await third
    await Promise.resolve()
    expect(hits).toEqual([])
  })
})

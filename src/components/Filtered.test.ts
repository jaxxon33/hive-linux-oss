import { compile } from 'svelte/compiler'
import { render } from 'svelte/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api', async (original) => ({
  ...(await original<typeof import('../lib/api')>()),
  api: new Proxy({} as Record<string, unknown>, { get: () => () => Promise.resolve(null) }),
}))

import Filtered from './Filtered.svelte'
import filteredSrc from './Filtered.svelte?raw'
import { hive } from '../lib/store.svelte'
import type { TriagePayload, TriageThread } from '../lib/types'

const ROOT_DONE = '1'.repeat(64)
const ROOT_OPEN = '2'.repeat(64)

function thread(over: Partial<TriageThread>): TriageThread {
  return {
    rootId: ROOT_DONE,
    channelId: '11111111-1111-4111-8111-111111111111',
    channelName: 'general',
    channelType: 'stream',
    rootAt: '2027-01-01T00:00:00Z',
    rootSnippet: 'Done item',
    title: 'Done item',
    lastId: ROOT_DONE,
    lastAt: '2027-01-01T00:01:00Z',
    lastLabel: 'Ada',
    lastSnippet: 'All finished',
    status: 'needs_you',
    reportKind: 'done',
    count: 2,
    ...over,
  }
}

beforeEach(() => {
  hive.path = []
  hive.payload = {
    revision: 1,
    generatedAt: '2027-01-01T00:02:00Z',
    needsYou: 2,
    counts: { decisions: 1, done: 1, unclassified: 0, waiting: 0, seedsDue: 0 },
    channels: [],
    threads: [
      thread({ rootId: ROOT_DONE, title: 'Shipped release', reportKind: 'done' }),
      thread({ rootId: ROOT_OPEN, title: 'Open question', reportKind: 'question' }),
    ],
  } as unknown as TriagePayload
})

afterEach(() => {
  hive.stop()
  hive.path = []
  hive.payload = null
})

describe('Filtered view navigation', () => {
  it('renders matching filtered threads and pushes threads onto the back stack via hive.go', () => {
    const html = render(Filtered, { props: { filter: 'done' } }).body
    expect(html).toContain('Shipped release')
    expect(html).not.toContain('Open question')

    const compiled = compile(filteredSrc, { filename: 'Filtered.svelte', generate: 'client' })
    expect(compiled.warnings).toEqual([])
    expect(filteredSrc).toContain("hive.go({ name: 'thread', rootId: t.rootId })")
    expect(filteredSrc).not.toContain('hive.openThread(')
  })

  it('returns to the filtered list on Back after opening a thread with hive.go', () => {
    hive.go({ name: 'filtered', filter: 'done' })
    hive.go({ name: 'thread', rootId: ROOT_DONE })
    expect(hive.route).toEqual({ name: 'thread', rootId: ROOT_DONE })

    hive.back()
    expect(hive.route).toEqual({ name: 'filtered', filter: 'done' })

    hive.back()
    expect(hive.route).toEqual({ name: 'home' })
  })
})

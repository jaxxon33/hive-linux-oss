import { render } from 'svelte/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Deck from './Deck.svelte'
import Home from './Home.svelte'
import deckSrc from './Deck.svelte?raw'
import threadSrc from './Thread.svelte?raw'
import { hive } from '../lib/store.svelte'
import { deckQueue } from '../lib/triage'
import type { TriagePayload, TriageThread } from '../lib/types'

function makeThread(over: Partial<TriageThread> = {}): TriageThread {
  return {
    rootId: 'a'.repeat(64),
    channelId: '11111111-1111-4111-8111-111111111111',
    channelName: 'general',
    channelType: 'stream',
    rootAt: '2026-10-17T10:00:00Z',
    rootSnippet: 'Need a decision',
    title: 'Need a decision',
    lastId: 'a'.repeat(64),
    lastAt: '2026-10-17T10:00:00Z',
    lastLabel: 'Agent',
    lastSnippet: 'Need a decision',
    status: 'needs_you',
    count: 1,
    ...over,
  }
}

function makePayload(threads: TriageThread[] = []): TriagePayload {
  return {
    revision: 1,
    generatedAt: '2026-10-17T10:00:00Z',
    needsYou: threads.filter((t) => t.status === 'needs_you').length,
    counts: { decisions: 0, done: 0, unclassified: 0, waiting: 0, seedsDue: 0 },
    channels: [],
    threads,
  }
}

beforeEach(() => {
  vi.stubGlobal('document', { hidden: false })
  hive.server = 'https://hive.example'
  hive.payload = null
  hive.inboxSavedAt = null
  hive.error = null
  hive.device = null
  hive.signing = { saved: false, pubkey: null }
  hive.deck = null
  hive.path = []
})

afterEach(() => {
  hive.payload = null
  hive.inboxSavedAt = null
  hive.error = null
  hive.device = null
  hive.signing = { saved: false, pubkey: null }
  hive.deck = null
  hive.path = []
  vi.unstubAllGlobals()
})

describe('Home Next button', () => {
  it('stays enabled while loading and when nothing needs you', () => {
    const loadingHtml = render(Home).body
    expect(loadingHtml).toMatch(/<button[^>]*>Next<\/button>/)
    expect(loadingHtml).not.toMatch(/<button[^>]*disabled[^>]*>Next<\/button>/)

    hive.payload = makePayload([])
    const emptyHtml = render(Home).body
    expect(emptyHtml).toMatch(/<button[^>]*>Next<\/button>/)
    expect(emptyHtml).not.toMatch(/<button[^>]*disabled[^>]*>Next<\/button>/)
  })
})

describe('Deck empty, loading, and read-only states', () => {
  it('shows Loading the hive… when payload or deck queue is not ready yet', () => {
    const html = render(Deck).body
    expect(html).toContain('data-testid="deck-loading"')
    expect(html).toContain('Loading the hive…')
    expect(html).not.toContain('data-testid="deck-readonly"')
  })

  it('shows the load error if initial load failed with no payload', () => {
    hive.error = 'Network error: offline'
    const html = render(Deck).body
    expect(html).toContain('data-testid="deck-load-error"')
    expect(html).toContain('Network error: offline')
    expect(html).not.toContain('data-testid="deck-loading"')
  })

  it('shows All clear when the inbox is loaded and nothing needs you', () => {
    hive.payload = makePayload([])
    hive.deck = deckQueue([], { kind: 'home' })
    const html = render(Deck).body
    expect(html).toContain('data-testid="deck-end"')
    expect(html).toContain('All clear')
    expect(html).not.toContain('data-testid="deck-readonly"')
  })

  it('shows the offline saved-inbox banner when inboxSavedAt is set', () => {
    const t = makeThread()
    hive.payload = makePayload([t])
    hive.deck = deckQueue([t], { kind: 'home' })
    hive.inboxSavedAt = Date.now()
    hive.device = { paired: true, scope: 'triage' }
    const html = render(Deck).body
    expect(html).toContain('data-testid="deck-readonly"')
    expect(html).toContain('Connect to the server to settle and snooze.')
  })

  it('shows the view-only banner for a paired view-only device', () => {
    const t = makeThread()
    hive.payload = makePayload([t])
    hive.deck = deckQueue([t], { kind: 'home' })
    hive.device = { paired: true, scope: 'view' }
    const html = render(Deck).body
    expect(html).toContain('data-testid="deck-readonly"')
    expect(html).toContain('This device is view-only.')
  })

  it('shows the unpaired banner when neither paired for triage nor signed in', () => {
    const t = makeThread()
    hive.payload = makePayload([t])
    hive.deck = deckQueue([t], { kind: 'home' })
    hive.device = { paired: false }
    const html = render(Deck).body
    expect(html).toContain('data-testid="deck-readonly"')
    expect(html).toContain('Connect this device in Settings (pair it, or save your signing identity) to snooze.')
  })

  it('hides the read-only banner when the device can triage', () => {
    const t = makeThread()
    hive.payload = makePayload([t])
    hive.deck = deckQueue([t], { kind: 'home' })
    hive.device = { paired: true, scope: 'triage' }
    const html = render(Deck).body
    expect(html).toContain('data-testid="deck-card"')
    expect(html).not.toContain('data-testid="deck-readonly"')
  })

  it('captures the deck queue automatically once payload arrives after opening', () => {
    expect(deckSrc).toContain('if (!current) {')
    expect(deckSrc).toContain('hive.deck = deckQueue(list, scope)')
  })

  it('uses threadReadOnlyBanner in Thread actions for offline, view-only, and unpaired banners', () => {
    expect(threadSrc).toContain('threadReadOnlyBanner({ inboxSavedAt: hive.inboxSavedAt, device: hive.device })')
    expect(threadSrc).toContain('data-testid="thread-readonly">{readOnlyBanner}</div>')
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesktopHttp } from './desktop'
import type { DisplaysHttp } from './displays'
import type { ChatConfig, TriageChannel, TriagePayload, TriageThread, UsagePayload } from './types'

const server = vi.hoisted(() => ({
  appInfo: vi.fn(),
  getServer: vi.fn(),
  setServer: vi.fn(),
  triage: vi.fn(),
  triageAction: vi.fn(),
  changes: vi.fn(),
  deviceStatus: vi.fn(),
  desktopStatus: vi.fn(),
  displays: vi.fn(),
  signingStatus: vi.fn(),
  inboxCacheKey: vi.fn(),
  chatConfig: vi.fn(),
  usage: vi.fn(),
  agentTiles: vi.fn(),
  gx10: vi.fn(),
  version: vi.fn(),
}))

vi.mock('./api', async () => {
  const actual = await vi.importActual<typeof import('./api')>('./api')
  return { ...actual, api: { ...actual.api, ...server } }
})

import { ApiError } from './api'
import { saveInbox } from './inbox-cache'
import { hive, UNDO_MS } from './store.svelte'

const CHANNEL_A = '11111111-1111-4111-8111-111111111111'
const CHANNEL_B = '22222222-2222-4222-8222-222222222222'
const ROOT_1 = '1'.repeat(64)
const ROOT_2 = '2'.repeat(64)
const EVENT_1 = '3'.repeat(64)
const EVENT_2 = '4'.repeat(64)
const AGENT_PK = 'a'.repeat(64)
const OWNER_PK = 'b'.repeat(64)

function makeChannel(overrides: Partial<TriageChannel> = {}): TriageChannel {
  return {
    channelId: CHANNEL_A,
    channelName: 'alpha',
    channelType: 'stream',
    status: 'needs_you',
    counts: { needs_you: 1, in_flight: 0, snoozed: 0, settled: 0 },
    lastAt: '2026-12-01T12:00:00Z',
    ...overrides,
  }
}

function makeThread(overrides: Partial<TriageThread> = {}): TriageThread {
  return {
    rootId: ROOT_1,
    channelId: CHANNEL_A,
    channelName: 'alpha',
    channelType: 'stream',
    status: 'needs_you',
    title: 'Thread One',
    rootAt: '2026-12-01T10:00:00Z',
    rootSnippet: 'Start',
    lastId: EVENT_1,
    lastAt: '2026-12-01T11:55:00Z',
    lastLabel: 'Agent',
    lastSnippet: 'Question?',
    reportKind: 'question',
    waiting: null,
    count: 2,
    snoozeUntil: null,
    followUp: null,
    proposal: null,
    ...overrides,
  }
}

function makePayload(overrides: Partial<TriagePayload> = {}): TriagePayload {
  return {
    generatedAt: '2026-12-01T12:00:00Z',
    revision: 1,
    needsYou: 1,
    channels: [makeChannel()],
    threads: [makeThread()],
    counts: { decisions: 1, done: 0, unclassified: 0, waiting: 0, seedsDue: 0, suggestedSettles: 0 },
    ...overrides,
  }
}

function makeStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  }
}

let visibilityListeners: (() => void)[] = []
let docHidden = false

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(Date.parse('2026-12-01T12:00:00Z'))
  visibilityListeners = []
  docHidden = false
  vi.stubGlobal('document', {
    get hidden() {
      return docHidden
    },
    addEventListener: (event: string, fn: () => void) => {
      if (event === 'visibilitychange') visibilityListeners.push(fn)
    },
  })
  vi.stubGlobal('localStorage', makeStorage())

  hive.stop()
  hive.server = 'https://hive.example'
  hive.payload = null
  hive.inboxSavedAt = null
  hive.error = null
  hive.refused = false
  hive.workingActivity = null
  hive.usage = null
  hive.usageOn = false
  hive.agentTiles = null
  hive.gx10 = null
  hive.hasGx10 = false
  hive.backend = null
  hive.app = null
  hive.device = null
  hive.desktop = null
  hive.desktopError = null
  hive.desktopControl = false
  hive.displays = null
  hive.displayAccess = 'none'
  hive.signing = { saved: false, pubkey: null }
  hive.notice = null
  hive.path = []
  hive.modal = null
  hive.focusRequest = null
  hive.deck = null
  hive.undoOffer = null
  hive.connectionError = null
  hive.connectionNotice = null
  hive.refusedAddress = null
  hive.now = Date.now()

  server.appInfo.mockResolvedValue({ version: '0.2.0', commit: 'abc1234' })
  server.getServer.mockResolvedValue('https://hive.example')
  server.setServer.mockImplementation(async (url: string) => url)
  server.deviceStatus.mockResolvedValue({ paired: true, scope: 'triage' })
  server.desktopStatus.mockResolvedValue({ status: 404, body: {} } satisfies DesktopHttp)
  server.displays.mockResolvedValue({ status: 404, body: {} } satisfies DisplaysHttp)
  server.inboxCacheKey.mockResolvedValue('server-key')
  server.signingStatus.mockResolvedValue({ saved: false, pubkey: null })
  server.triage.mockResolvedValue(makePayload())
  server.triageAction.mockResolvedValue({ revision: 2, refused: [] })
  server.changes.mockReturnValue(new Promise(() => {}))
  server.chatConfig.mockResolvedValue({
    ownerPubkey: OWNER_PK,
    nip98EventsUrl: 'https://relay.example/events',
    relayUrl: 'wss://relay.example',
    mediaHost: 'relay.example',
    usageConfigured: true,
  } satisfies ChatConfig)
  server.usage.mockResolvedValue({
    refreshedAt: '2026-12-01T12:00:00Z',
    cacheSeconds: 60,
    providers: [],
  } satisfies UsagePayload)
  server.agentTiles.mockResolvedValue({ agents: [], uses: {} })
  server.gx10.mockResolvedValue(null)
  server.version.mockResolvedValue({ version: '1.0.0', commit: 'def5678' })
})

afterEach(() => {
  hive.stop()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('navigation, selectors, tones, and deck queue', () => {
  it('manages route stack, focusRequest lifecycle, openDeck, and goNextFrom', () => {
    const t1 = makeThread({ rootId: ROOT_1, channelId: CHANNEL_A, reportKind: 'question' })
    const t2 = makeThread({ rootId: ROOT_2, channelId: CHANNEL_A, reportKind: 'done' })
    hive.payload = makePayload({ threads: [t1, t2] })

    expect(hive.route).toEqual({ name: 'home' })
    expect(hive.screenRoot).toBeNull()
    expect(hive.hasServer).toBe(true)
    expect(hive.titleOf(CHANNEL_A)).toBe('#alpha')
    expect(hive.titleOf('missing')).toBe('#project')

    hive.go({ name: 'projects' })
    expect(hive.route).toEqual({ name: 'projects' })
    hive.back()
    expect(hive.route).toEqual({ name: 'home' })

    hive.openSearchHit({ rootId: ROOT_1, eventId: EVENT_1 })
    expect(hive.modal).toBeNull()
    expect(hive.route).toEqual({ name: 'thread', rootId: ROOT_1 })
    expect(hive.screenRoot).toBe(ROOT_1)
    expect(hive.focusRequest).toEqual({ rootId: ROOT_1, eventId: EVENT_1 })

    // Re-opening same thread preserves focusRequest; opening another clears it.
    hive.openThread({ rootId: ROOT_1 })
    expect(hive.focusRequest).toEqual({ rootId: ROOT_1, eventId: EVENT_1 })
    hive.openThread({ rootId: ROOT_2 })
    expect(hive.focusRequest).toBeNull()

    hive.goNextFrom(t1)
    expect(hive.route).toEqual({ name: 'thread', rootId: ROOT_2 })
    hive.goNextFrom(t2)
    expect(hive.route).toEqual({ name: 'thread', rootId: ROOT_1 })

    hive.openDeck()
    expect(hive.route).toEqual({ name: 'deck' })
    expect(hive.deck?.rootIds).toEqual([ROOT_1, ROOT_2])

    // Empty needs-you queue does not open Deck.
    hive.goHome()
    hive.payload = makePayload({ threads: [makeThread({ status: 'settled' })] })
    hive.openDeck()
    expect(hive.route).toEqual({ name: 'home' })
    hive.goNextFrom(null)
    expect(hive.route).toEqual({ name: 'home' })
  })

  it('computes homeProjects open/closed/quiet splits, working status, and agent rings', () => {
    const quietChannel = makeChannel({
      channelId: CHANNEL_B,
      channelName: 'beta',
      status: 'settled',
      counts: { needs_you: 0, in_flight: 0, snoozed: 0, settled: 1 },
      lastAt: '2026-11-01T00:00:00Z',
    })
    const openChannel = makeChannel({ channelId: CHANNEL_A, channelName: 'alpha' })
    hive.payload = makePayload({
      channels: [openChannel, quietChannel],
      threads: [
        makeThread({ rootId: ROOT_1, channelId: CHANNEL_A }),
        makeThread({ rootId: ROOT_2, channelId: CHANNEL_B, status: 'settled', lastAt: '2026-11-01T00:00:00Z' }),
      ],
    })

    expect(hive.channelById(CHANNEL_A)?.channelName).toBe('alpha')
    expect(hive.threadById(ROOT_1)?.title).toBe('Thread One')
    expect(hive.stats(CHANNEL_A).fresh).toBe(1)
    expect(hive.projectTone(openChannel)).toBe('fresh')
    expect(hive.projectTone(quietChannel)).toBe('quiet')

    const split = hive.homeProjects()
    expect(split.open.map((c) => c.channelId)).toEqual([CHANNEL_A])
    expect(split.closed.map((c) => c.channelId)).toEqual([CHANNEL_B])
    // One idle closed project stays ungrouped; two+ idle closed projects group into quiet.
    expect(split.quiet).toEqual([])
    const quietChannel2 = makeChannel({
      channelId: '33333333-3333-4333-8333-333333333333',
      channelName: 'gamma',
      status: 'settled',
      counts: { needs_you: 0, in_flight: 0, snoozed: 0, settled: 1 },
      lastAt: '2026-11-02T00:00:00Z',
    })
    hive.payload = makePayload({
      channels: [openChannel, quietChannel, quietChannel2],
      threads: hive.payload!.threads,
    })
    expect(hive.homeProjects().quiet.map((c) => c.channelId).sort()).toEqual([
      CHANNEL_B,
      '33333333-3333-4333-8333-333333333333',
    ])

    // Active work in a closed channel promotes it into open.
    hive.workingActivity = {
      generatedAt: '2026-12-01T11:59:55Z',
      entries: [
        {
          pubkey: AGENT_PK,
          channelId: CHANNEL_B,
          rootId: ROOT_2,
          expiresAt: '2026-12-01T12:05:00Z',
        },
      ],
    }
    expect(hive.working({ channelId: CHANNEL_B })).toBe(true)
    expect(hive.homeProjects().open.map((c) => c.channelId)).toEqual([CHANNEL_A, CHANNEL_B])

    hive.agentTiles = {
      uses: { [AGENT_PK]: 4 },
      agents: [
        {
          pubkey: AGENT_PK,
          pool: 'codex',
          poolTitle: 'Codex',
          left: 65,
          blocked: false,
          free: false,
          small: false,
          resetsAt: '2026-12-01T17:00:00Z',
          windowSeconds: 5 * 3600,
        },
      ],
    }
    const ring = hive.agentRing(AGENT_PK)
    expect(ring?.kind).toBe('used')
    expect(hive.agentRing('c'.repeat(64))).toBeNull()
  })
})

describe('undo lifecycle, inbox cache, and server switching', () => {
  it('offers, expires, applies, refuses, and handles errors on undo', async () => {
    hive.offerUndo('Settled', ROOT_1)
    expect(hive.undoOffer?.rootId).toBe(ROOT_1)

    await hive.undo()
    expect(server.triageAction).toHaveBeenCalledWith({ action: 'undo', rootIds: [ROOT_1] })
    expect(hive.notice).toBe('Undone')
    expect(hive.undoOffer).toBeNull()

    // Server refusal surfaces the conflict notice.
    hive.offerUndo('Snoozed', ROOT_1)
    server.triageAction.mockResolvedValueOnce({ refused: [ROOT_1] })
    await hive.undo()
    expect(hive.notice).toBe('Too late to undo: the thread changed.')

    // Network/API error surfaces the error message.
    hive.offerUndo('Settled', ROOT_1)
    server.triageAction.mockRejectedValueOnce(new ApiError('http', 'Offline'))
    await hive.undo()
    expect(hive.notice).toBe('Offline')

    // Auto-expiry clears the toast after UNDO_MS.
    hive.offerUndo('Settled', ROOT_2)
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    expect(hive.undoOffer).toBeNull()
  })

  it('restores saved inbox on init, blocks triage until live refresh, and drops cache on forget', async () => {
    saveInbox(localStorage, 'server-key', makePayload({ revision: 9 }), Date.now())
    let resolveLive!: (value: TriagePayload) => void
    server.triage.mockReturnValueOnce(new Promise<TriagePayload>((r) => (resolveLive = r)))

    await hive.init()
    expect(hive.app).toEqual({ version: '0.2.0', commit: 'abc1234' })
    expect(hive.payload?.revision).toBe(9)
    expect(hive.inboxSavedAt).not.toBeNull()
    hive.signing = { saved: true, pubkey: OWNER_PK }
    expect(hive.canTriage).toBe(false)

    // Live refresh replaces cached inbox and unlocks triage.
    resolveLive(makePayload({ revision: 10 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(hive.payload?.revision).toBe(10)
    expect(hive.inboxSavedAt).toBeNull()
    expect(hive.canTriage).toBe(true)

    // Returning from background triggers caughtUp().
    const beforeRefresh = server.triage.mock.calls.length
    docHidden = true
    visibilityListeners.forEach((fn) => fn())
    docHidden = false
    visibilityListeners.forEach((fn) => fn())
    await vi.advanceTimersByTimeAsync(0)
    expect(server.triage.mock.calls.length).toBeGreaterThan(beforeRefresh)

    // Explicit forgetSavedInbox clears cached state when showing cached data.
    hive.inboxSavedAt = Date.now()
    hive.forgetSavedInbox()
    expect(hive.payload).toBeNull()
    expect(hive.inboxSavedAt).toBeNull()
  })

  it('resets state on setServer and records refusedAddress when first save fails', async () => {
    hive.payload = makePayload()
    hive.notice = 'old'
    hive.desktopError = 'old err'
    await hive.setServer('https://next.example')
    expect(hive.server).toBe('https://next.example')
    expect(hive.connectionNotice).toBe('Saved.')
    expect(hive.route).toEqual({ name: 'settings' })
    expect(hive.notice).toBeNull()

    // Clearing server address stops polling and sets cleared notice.
    await hive.setServer('')
    expect(hive.server).toBe('')
    expect(hive.connectionNotice).toBe('Server address cleared.')

    // Failing to save first address stores refusedAddress for retry.
    server.setServer.mockRejectedValueOnce(new ApiError('http', 'Unreachable host'))
    await expect(hive.setServer('https://bad.example')).rejects.toThrow('Unreachable host')
    expect(hive.connectionError).toBe('Unreachable host')
    expect(hive.refusedAddress).toBe('https://bad.example')
  })
})

describe('telemetry, send confirmation polling, desktop control, and displays', () => {
  it('polls telemetry with usageEnabled gate, caches version and chatConfig, and tracks GX10', async () => {
    const sample = { ok: true, stale: false, error: null, collectedAt: '2026-12-01T12:00:00Z', gpuPercent: 42 }
    server.gx10.mockResolvedValue(sample)
    await hive.refreshTelemetry()

    expect(hive.usageOn).toBe(true)
    expect(hive.usage).not.toBeNull()
    expect(hive.hasGx10).toBe(true)
    expect(hive.backend).toEqual({ version: '1.0.0', commit: 'def5678' })
    expect(server.chatConfig).toHaveBeenCalledTimes(1)
    expect(server.version).toHaveBeenCalledTimes(1)

    // Second telemetry refresh within 5 minutes reuses cached chatConfig and skips version fetch.
    await hive.refreshTelemetry()
    expect(server.chatConfig).toHaveBeenCalledTimes(1)
    expect(server.version).toHaveBeenCalledTimes(1)

    // When usageConfigured is false, api.usage is not called.
    hive.stop()
    server.chatConfig.mockResolvedValueOnce({
      ownerPubkey: OWNER_PK,
      nip98EventsUrl: 'https://relay.example/events',
      relayUrl: 'wss://relay.example',
      mediaHost: 'relay.example',
      usageConfigured: false,
    })
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    server.usage.mockClear()
    await hive.refreshTelemetry()
    expect(hive.usageOn).toBe(false)
    expect(server.usage).not.toHaveBeenCalled()
  })

  it('polls refreshAfterSend until the sent event appears', async () => {
    server.triage
      .mockResolvedValueOnce(makePayload({ threads: [makeThread({ rootId: ROOT_1, lastId: EVENT_1 })] }))
      .mockResolvedValueOnce(makePayload({ threads: [makeThread({ rootId: ROOT_1, lastId: EVENT_2 })] }))

    const pending = hive.refreshAfterSend(ROOT_1, EVENT_2)
    await vi.advanceTimersByTimeAsync(1000)
    await pending
    expect(server.triage).toHaveBeenCalledTimes(2)
    expect(hive.payload?.threads[0].lastId).toBe(EVENT_2)
  })

  it('updates desktop and display state and respects desktopControl lock', async () => {
    const readyDesktop: DesktopHttp = {
      status: 200,
      body: {
        enabled: true,
        epoch: 'e1',
        gen: 1,
        state: 'running',
      },
    }
    server.desktopStatus.mockResolvedValueOnce(readyDesktop)
    expect(await hive.refreshDesktop()).toBe(true)
    expect(hive.desktop?.epoch).toBe('e1')
    expect(hive.desktopError).toBeNull()

    // While desktopControl is active, background refreshes do not run.
    const ticket = hive.beginDesktopControl()
    expect(await hive.refreshDesktop()).toBe(false)
    hive.endDesktopControl(ticket)

    // 403 sets permission copy; network error sets unavailable copy.
    server.desktopStatus.mockResolvedValueOnce({ status: 403, body: {} })
    expect(await hive.refreshDesktop()).toBe(false)
    expect(hive.desktopError).toContain('not granted')

    server.desktopStatus.mockRejectedValueOnce(new Error('offline'))
    expect(await hive.refreshDesktop()).toBe(false)
    expect(hive.desktopError).toContain('unavailable')

    // Displays ready -> populates list; 403 -> clears list and marks locked.
    server.displays.mockResolvedValueOnce({
      status: 200,
      body: { displays: [{ id: 'tv1', name: 'Lounge TV', state: 'idle' }], addUrl: 'https://hive.example/add' },
    })
    await hive.refreshDisplays()
    expect(hive.displayAccess).toBe('ready')
    expect(hive.displays?.displays).toHaveLength(1)

    server.displays.mockResolvedValueOnce({ status: 403, body: {} })
    await hive.refreshDisplays()
    expect(hive.displayAccess).toBe('locked')
    expect(hive.displays).toBeNull()
  })
})

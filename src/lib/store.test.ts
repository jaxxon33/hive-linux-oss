// The inbox against a network that is slow or drops: what shows must be the
// newest answer, and it must catch up by itself once the server answers again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const server = vi.hoisted(() => ({
  triage: vi.fn(), changes: vi.fn(), deviceStatus: vi.fn(), signingStatus: vi.fn(),
  getServer: vi.fn(), setServer: vi.fn(), setupStatus: vi.fn(),
}))

vi.mock('./api', async (original) => {
  const nothing = () => Promise.resolve(null)
  return {
    ...(await original<typeof import('./api')>()),
    api: new Proxy(server as Record<string, unknown>, { get: (known, name: string) => known[name] ?? nothing }),
  }
})

import { ApiError } from './api'
import { hive } from './store.svelte'
import type { TriagePayload } from './types'

const inbox = (revision: number) =>
  ({ revision, generatedAt: '', needsYou: 0, counts: {}, threads: [], channels: [] }) as unknown as TriagePayload
const working = { generatedAt: '', entries: [] }
const offline = () => new ApiError('network', "Network error: couldn't reach the server.")

/** An answer to `/api/changes`. Never at once: Hive asks again straight away,
 *  so an instant answer would spin this process for ever. */
async function answerIn(ms: number, cursor: string) {
  await new Promise(resolve => setTimeout(resolve, ms))
  return { cursor, dataCursor: cursor, working }
}

/** An answer the test delivers when it likes. */
function later<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.useFakeTimers()
  const kept = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k),
  })
  vi.stubGlobal('document', { hidden: false, addEventListener: vi.fn() })
  hive.server = 'https://hive.example'
  hive.needsOwnerSetup = false
  hive.switching = false
  hive.path = []
  hive.modal = null
  hive.payload = null
  hive.error = null
  hive.refused = false
  hive.device = null
  hive.signing = { saved: false, pubkey: null }
  server.getServer.mockResolvedValue('https://hive.example')
  server.setServer.mockImplementation((url: string) => Promise.resolve(url))
  server.setupStatus.mockResolvedValue({ claimed: true })
  server.deviceStatus.mockResolvedValue({ paired: true, scope: 'triage', label: 'Phone' })
  server.signingStatus.mockResolvedValue({ saved: false, pubkey: null })
  server.triage.mockResolvedValue(inbox(1))
  server.changes.mockReturnValue(new Promise(() => {}))
})
afterEach(() => {
  hive.stop()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('overlapping reads of the inbox', () => {
  it('never lets a slow old answer replace a newer one', async () => {
    const slow = later<TriagePayload>()
    server.triage.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(inbox(2))
    const first = hive.refresh()
    await vi.advanceTimersByTimeAsync(0)
    await hive.refresh()
    slow.resolve(inbox(1))
    await first
    expect(hive.payload?.revision).toBe(2)
  })

  it('never lets an old failure put an error over a newer answer', async () => {
    const slow = later<TriagePayload>()
    server.triage.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(inbox(2))
    const first = hive.refresh()
    await vi.advanceTimersByTimeAsync(0)
    await hive.refresh()
    slow.reject(offline())
    await first
    expect(hive.error).toBeNull()
  })

  it('shows an answer that comes while a newer read is still on its way', async () => {
    const newer = later<TriagePayload>()
    server.triage.mockResolvedValueOnce(inbox(1)).mockReturnValueOnce(newer.promise)
    const first = hive.refresh()
    const second = hive.refresh()
    await first
    expect(hive.payload?.revision).toBe(1)
    newer.resolve(inbox(2))
    await second
    expect(hive.payload?.revision).toBe(2)
  })
})

describe('a network that drops', () => {
  it('reads a change again when its first read fails', async () => {
    server.changes
      .mockResolvedValueOnce({ cursor: 'a', dataCursor: 'a', working })
      .mockResolvedValueOnce({ cursor: 'b', dataCursor: 'b', working })
      .mockImplementation((cursor: string) =>
        cursor === 'b' ? new Promise(() => {}) : answerIn(100, 'b'))
    server.triage
      .mockResolvedValueOnce(inbox(1)) // start()
      .mockResolvedValueOnce(inbox(1)) // change a
      .mockRejectedValueOnce(offline()) // change b: the network drops here
      .mockResolvedValue(inbox(2))
    hive.start()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(hive.payload?.revision).toBe(2)
    expect(hive.error).toBeNull()
  })

  it('clears the error once the server answers, even if nothing changed', async () => {
    server.changes
      .mockResolvedValueOnce({ cursor: 'a', dataCursor: 'a', working })
      .mockRejectedValueOnce(offline())
      .mockImplementation(() => answerIn(1000, 'a'))
    hive.start()
    await vi.advanceTimersByTimeAsync(0)
    server.triage.mockRejectedValueOnce(offline())
    await hive.refresh()
    expect(hive.error).toContain('Network error')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(hive.error).toBeNull()
  })

  it('does not read the inbox again for every answer once it is up to date', async () => {
    server.changes.mockImplementation(() => answerIn(1000, 'a'))
    hive.start()
    await vi.advanceTimersByTimeAsync(5000)
    const reads = server.triage.mock.calls.length
    await vi.advanceTimersByTimeAsync(20_000)
    expect(server.triage.mock.calls.length).toBe(reads)
  })

  it('does not hammer a server whose inbox keeps failing', async () => {
    server.changes.mockImplementation(() => answerIn(100, 'a'))
    server.triage.mockRejectedValue(offline())
    hive.start()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(server.triage.mock.calls.length).toBeLessThan(12)
  })
})

describe('access the server has taken away', () => {
  const refuse = () => server.triage.mockRejectedValue(new ApiError('auth_rejected', 'sign in or pair this device'))

  it('shows a revoked device as no longer paired, so it can connect again', async () => {
    await hive.refresh()
    expect(hive.canTriage).toBe(true)
    server.deviceStatus.mockResolvedValue({ paired: false })
    refuse()
    await hive.refresh()
    expect(hive.refused).toBe(true)
    expect(hive.device?.paired).toBe(false)
    expect(hive.canTriage).toBe(false)
  })

  it('notices that the sign-in ended, so it can be made again', async () => {
    server.signingStatus.mockResolvedValue({ saved: true, pubkey: 'a'.repeat(64) })
    await hive.refreshSigning()
    expect(hive.signing.saved).toBe(true)
    server.signingStatus.mockResolvedValue({ saved: false, pubkey: null })
    refuse()
    await hive.refresh()
    expect(hive.signing.saved).toBe(false)
  })

  it('keeps what it knows about this device when only the network failed', async () => {
    await hive.refresh()
    server.deviceStatus.mockRejectedValue(offline())
    server.triage.mockRejectedValue(offline())
    await hive.refresh()
    expect(hive.device?.paired).toBe(true)
    expect(hive.payload?.revision).toBe(1)
  })
})

describe('unclaimed-server setup gate', () => {
  it('locks navigation to Settings and skips inbox polling when saving an unclaimed server', async () => {
    server.setupStatus.mockResolvedValue({ claimed: false })
    await hive.setServer('https://unclaimed.example')

    expect(hive.needsOwnerSetup).toBe(true)
    expect(hive.needsSetup).toBe(true)
    expect(hive.route).toEqual({ name: 'settings' })
    expect(localStorage.getItem('hive.setup.pending.https://unclaimed.example')).toBe('1')
    expect(server.triage).not.toHaveBeenCalled()
    expect(server.changes).not.toHaveBeenCalled()

    hive.back()
    expect(hive.route).toEqual({ name: 'settings' })
    hive.go({ name: 'projects' })
    expect(hive.route).toEqual({ name: 'settings' })
    hive.openThread({ rootId: '1'.repeat(64) })
    expect(hive.route).toEqual({ name: 'settings' })
    hive.goHome()
    expect(hive.route).toEqual({ name: 'settings' })
  })

  it('unlocks navigation and starts polling once owner setup completes', async () => {
    server.setupStatus.mockResolvedValue({ claimed: false })
    await hive.setServer('https://unclaimed.example')
    expect(hive.needsOwnerSetup).toBe(true)

    hive.completeOwnerSetup()
    await vi.advanceTimersByTimeAsync(0)

    expect(hive.needsOwnerSetup).toBe(false)
    expect(hive.needsSetup).toBe(false)
    expect(localStorage.getItem('hive.setup.pending.https://unclaimed.example')).toBeNull()
    expect(server.triage).toHaveBeenCalled()

    hive.back()
    expect(hive.route).toEqual({ name: 'home' })
  })

  it('restores a persisted setup gate on init without hitting triage', async () => {
    localStorage.setItem('hive.setup.pending.https://unclaimed.example', '1')
    server.getServer.mockResolvedValue('https://unclaimed.example')
    server.setupStatus.mockResolvedValue({ claimed: false })

    await hive.init()
    expect(hive.needsOwnerSetup).toBe(true)
    expect(hive.needsSetup).toBe(true)
    expect(server.triage).not.toHaveBeenCalled()
    expect(server.changes).not.toHaveBeenCalled()
  })

  it('engages the gate if a server reports unclaimed after init without a persisted flag', async () => {
    server.getServer.mockResolvedValue('https://unclaimed.example')
    server.setupStatus.mockResolvedValue({ claimed: false })

    await hive.init()
    await vi.advanceTimersByTimeAsync(0)

    expect(hive.needsOwnerSetup).toBe(true)
    expect(hive.route).toEqual({ name: 'settings' })
    expect(hive.payload).toBeNull()
    expect(localStorage.getItem('hive.setup.pending.https://unclaimed.example')).toBe('1')
  })

  it('does not gate legacy servers without /api/setup/status and keeps prior state on failed switch', async () => {
    server.setupStatus.mockRejectedValue(new ApiError('setup_http', 'Could not check server setup (HTTP 404).'))
    await hive.setServer('https://legacy.example')
    expect(hive.needsOwnerSetup).toBe(false)
    expect(hive.needsSetup).toBe(false)

    server.setupStatus.mockResolvedValue({ claimed: false })
    await hive.setServer('https://unclaimed.example')
    expect(hive.needsOwnerSetup).toBe(true)

    server.setServer.mockRejectedValueOnce(new ApiError('invalid', 'Use only the server origin.'))
    await expect(hive.setServer('https://unclaimed.example/bad')).rejects.toThrow()
    expect(hive.server).toBe('https://unclaimed.example')
    expect(hive.needsOwnerSetup).toBe(true)

    await hive.setServer('')
    expect(hive.hasServer).toBe(false)
    expect(hive.needsOwnerSetup).toBe(false)
    expect(hive.needsSetup).toBe(true)
  })

  it('blocks openSearchHit without clearing modal or setting focusRequest while gated', async () => {
    server.setupStatus.mockResolvedValue({ claimed: false })
    await hive.setServer('https://unclaimed.example')
    hive.modal = { kind: 'restartAgents' }
    hive.focusRequest = null

    hive.openSearchHit({ rootId: '1'.repeat(64), eventId: '2'.repeat(64) })
    expect(hive.route).toEqual({ name: 'settings' })
    expect(hive.modal).toEqual({ kind: 'restartAgents' })
    expect(hive.focusRequest).toBeNull()
  })

  it('ignores a delayed startup answer after this device has claimed the server', async () => {
    const status = later<{ claimed: boolean }>()
    server.setupStatus.mockReturnValueOnce(status.promise)
    localStorage.setItem('hive.setup.pending.https://hive.example', '1')
    await hive.init()
    expect(hive.needsOwnerSetup).toBe(true)

    hive.completeOwnerSetup()
    hive.goHome()
    status.resolve({ claimed: false })
    await vi.advanceTimersByTimeAsync(0)

    expect(hive.needsOwnerSetup).toBe(false)
    expect(hive.route.name).toBe('home')
    expect(localStorage.getItem('hive.setup.pending.https://hive.example')).toBeNull()
    expect(hive.payload?.revision).toBe(1)
  })

  it('re-checks setup status on foreground resume and unlocks if claimed from another device', async () => {
    const listeners: Array<() => void> = []
    vi.stubGlobal('document', {
      hidden: false,
      addEventListener: (event: string, fn: () => void) => {
        if (event === 'visibilitychange') listeners.push(fn)
      },
    })
    localStorage.setItem('hive.setup.pending.https://unclaimed.example', '1')
    server.getServer.mockResolvedValue('https://unclaimed.example')
    server.setupStatus
      .mockRejectedValueOnce(new ApiError('network', 'Offline'))
      .mockResolvedValueOnce({ claimed: true })

    await hive.init()
    await vi.advanceTimersByTimeAsync(0)
    expect(hive.needsOwnerSetup).toBe(true)
    expect(server.triage).not.toHaveBeenCalled()

    for (const fn of listeners) fn()
    await vi.advanceTimersByTimeAsync(0)
    expect(hive.needsOwnerSetup).toBe(false)
    expect(localStorage.getItem('hive.setup.pending.https://unclaimed.example')).toBeNull()
    expect(server.triage).toHaveBeenCalled()
  })
})

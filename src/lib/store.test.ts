// The inbox against a network that is slow or drops: what shows must be the
// newest answer, and it must catch up by itself once the server answers again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const server = vi.hoisted(() => ({
  triage: vi.fn(), changes: vi.fn(), deviceStatus: vi.fn(), signingStatus: vi.fn(),
  pairingStart: vi.fn(), pairingPoll: vi.fn(), setServer: vi.fn(),
  getServer: vi.fn(), appInfo: vi.fn(),
}))

vi.mock('./api', async (original) => {
  const nothing = () => Promise.resolve(null)
  return {
    ...(await original<typeof import('./api')>()),
    api: new Proxy(server as Record<string, unknown>, { get: (known, name: string) => known[name] ?? nothing }),
  }
})

import { ApiError } from './api'
import { hive, PAIRING_LIMIT_MS, PAIRING_POLL_MS } from './store.svelte'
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
  vi.stubGlobal('document', { hidden: false })
  hive.server = 'https://hive.example'
  hive.payload = null
  hive.error = null
  hive.refused = false
  hive.device = null
  hive.path = []
  hive.signing = { saved: false, pubkey: null }
  server.deviceStatus.mockResolvedValue({ paired: true, scope: 'triage', label: 'Phone' })
  server.signingStatus.mockResolvedValue({ saved: false, pubkey: null })
  server.triage.mockResolvedValue(inbox(1))
  server.changes.mockReturnValue(new Promise(() => {}))
  server.setServer.mockImplementation((url: string) => Promise.resolve(url))
  server.getServer.mockResolvedValue('https://hive.example')
  server.appInfo.mockResolvedValue({ version: '0.2.0', commit: 'abc1234' })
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


describe('pairing survives leaving Settings', () => {
  const started = { userCode: 'ABCD1234', deviceCode: 'dev-1', expiresAt: '2099-01-01T00:00:00Z' }

  beforeEach(() => {
    server.deviceStatus.mockResolvedValue({ paired: false })
    server.pairingStart.mockResolvedValue(started)
  })

  it('keeps the pairing code and keeps polling across leaving Settings and returning', async () => {
    server.pairingPoll
      .mockResolvedValueOnce({ status: 'pending' })
      .mockResolvedValueOnce({ status: 'approved', scope: 'triage', label: 'Phone' })
    hive.go({ name: 'settings' })
    await hive.beginPairing('Phone')
    expect(hive.pairing).toEqual(started)

    // Leave Settings (as tapping Back does, unmounting Settings.svelte).
    hive.back()
    expect(hive.route.name).toBe('home')
    await vi.advanceTimersByTimeAsync(PAIRING_POLL_MS)
    expect(server.pairingPoll).toHaveBeenCalledTimes(1)
    expect(hive.pairing).toEqual(started)

    // Return to Settings: the same pairing code is still waiting.
    hive.go({ name: 'settings' })
    expect(hive.pairing?.userCode).toBe('ABCD1234')

    server.deviceStatus.mockResolvedValue({ paired: true, scope: 'triage', label: 'Phone' })
    await vi.advanceTimersByTimeAsync(PAIRING_POLL_MS)
    expect(server.pairingPoll).toHaveBeenCalledTimes(2)
    expect(hive.pairing).toBeNull()
    expect(hive.pairingError).toBeNull()
    expect(hive.device).toEqual({ paired: true, scope: 'triage', label: 'Phone' })
  })

  it('completes approval and refreshes while away from Settings', async () => {
    server.pairingPoll.mockResolvedValueOnce({ status: 'approved', scope: 'triage', label: 'Phone' })
    hive.go({ name: 'settings' })
    await hive.beginPairing('Phone')
    hive.goHome()

    server.deviceStatus.mockResolvedValue({ paired: true, scope: 'triage', label: 'Phone' })
    await vi.advanceTimersByTimeAsync(PAIRING_POLL_MS)
    expect(hive.route.name).toBe('home')
    expect(hive.pairing).toBeNull()
    expect(hive.canTriage).toBe(true)

    await vi.advanceTimersByTimeAsync(PAIRING_POLL_MS * 3)
    expect(server.pairingPoll).toHaveBeenCalledTimes(1)
  })

  it('records expiry while away from Settings and stops polling', async () => {
    server.pairingPoll.mockResolvedValueOnce({ status: 'expired' })
    await hive.beginPairing('Phone')
    hive.goHome()

    await vi.advanceTimersByTimeAsync(PAIRING_POLL_MS)
    expect(hive.pairing).toBeNull()
    expect(hive.pairingError).toBe('The code expired. Try again.')

    await vi.advanceTimersByTimeAsync(PAIRING_POLL_MS * 3)
    expect(server.pairingPoll).toHaveBeenCalledTimes(1)
  })

  it('stops polling after the local 11-minute deadline, ignoring a skewed expiresAt', async () => {
    server.pairingStart.mockResolvedValueOnce({ ...started, expiresAt: '1999-01-01T00:00:00Z' })
    server.pairingPoll.mockResolvedValue({ status: 'pending' })
    await hive.beginPairing('Phone')

    await vi.advanceTimersByTimeAsync(PAIRING_POLL_MS)
    expect(hive.pairing?.userCode).toBe('ABCD1234')
    expect(hive.pairingError).toBeNull()

    await vi.advanceTimersByTimeAsync(PAIRING_LIMIT_MS + PAIRING_POLL_MS)
    expect(hive.pairing).toBeNull()
    expect(hive.pairingError).toBe('The code expired. Try again.')
    const pollsAtStop = server.pairingPoll.mock.calls.length
    await vi.advanceTimersByTimeAsync(PAIRING_POLL_MS * 3)
    expect(server.pairingPoll).toHaveBeenCalledTimes(pollsAtStop)
  })

  it('cancels an in-flight pairing start when switching servers', async () => {
    const start = later<typeof started>()
    server.pairingStart.mockReturnValueOnce(start.promise)
    const pending = hive.beginPairing('Phone')
    expect(hive.pairingStarting).toBe(true)

    await hive.setServer('https://other.example')
    expect(hive.pairingStarting).toBe(false)
    start.resolve(started)
    await pending

    expect(hive.pairing).toBeNull()
    await vi.advanceTimersByTimeAsync(PAIRING_POLL_MS * 2)
    expect(server.pairingPoll).not.toHaveBeenCalled()
  })

  it('cancels an in-flight pairing poll when switching servers', async () => {
    const poll = later<{ status: string }>()
    server.pairingPoll.mockReturnValueOnce(poll.promise)
    await hive.beginPairing('Phone')
    await vi.advanceTimersByTimeAsync(PAIRING_POLL_MS)
    expect(server.pairingPoll).toHaveBeenCalledTimes(1)

    await hive.setServer('https://other.example')
    // Let the new server's own start() refresh finish before checking the stale poll.
    await vi.advanceTimersByTimeAsync(0)
    const refreshesAfterSwitch = server.triage.mock.calls.length
    poll.resolve({ status: 'approved' })
    await vi.advanceTimersByTimeAsync(0)

    expect(hive.pairing).toBeNull()
    expect(hive.pairingError).toBeNull()
    expect(server.triage).toHaveBeenCalledTimes(refreshesAfterSwitch)
  })

  it('supersedes an earlier in-flight pairingStart if beginPairing is called again', async () => {
    const first = later<typeof started>()
    const second = { userCode: 'WXYZ9876', deviceCode: 'dev-2', expiresAt: '2099-01-01T00:00:00Z' }
    server.pairingStart.mockReturnValueOnce(first.promise).mockResolvedValueOnce(second)
    server.pairingPoll.mockResolvedValue({ status: 'pending' })

    const p1 = hive.beginPairing('Phone')
    await hive.beginPairing('Phone')
    first.resolve(started)
    await p1

    expect(hive.pairing).toEqual(second)
    await vi.advanceTimersByTimeAsync(PAIRING_POLL_MS)
    expect(server.pairingPoll).toHaveBeenCalledTimes(1)
    expect(server.pairingPoll).toHaveBeenCalledWith('dev-2')
  })

  it('cancels active pairing when refresh sees this device is already paired', async () => {
    server.pairingPoll.mockResolvedValue({ status: 'pending' })
    await hive.beginPairing('Phone')
    expect(hive.pairing).toEqual(started)

    server.deviceStatus.mockResolvedValue({ paired: true, scope: 'triage', label: 'Owner' })
    await hive.refresh()
    expect(hive.pairing).toBeNull()

    await vi.advanceTimersByTimeAsync(PAIRING_POLL_MS * 3)
    expect(server.pairingPoll).not.toHaveBeenCalled()
  })

  it('polls immediately on resume without overlapping an in-flight poll', async () => {
    const listeners: Array<() => void> = []
    const doc = {
      hidden: false,
      addEventListener: (event: string, fn: () => void) => {
        if (event === 'visibilitychange') listeners.push(fn)
      },
    }
    vi.stubGlobal('document', doc)
    const firstPoll = later<{ status: string }>()
    server.pairingPoll.mockReturnValueOnce(firstPoll.promise).mockResolvedValueOnce({ status: 'pending' })

    await hive.init()
    await hive.beginPairing('Phone')
    expect(server.pairingPoll).not.toHaveBeenCalled()

    // Returning from another app polls immediately instead of waiting for the 3s timer.
    for (const fn of listeners) fn()
    await vi.advanceTimersByTimeAsync(0)
    expect(server.pairingPoll).toHaveBeenCalledTimes(1)

    // A second visibility event while that poll is still in flight does not overlap.
    for (const fn of listeners) fn()
    await vi.advanceTimersByTimeAsync(0)
    expect(server.pairingPoll).toHaveBeenCalledTimes(1)

    firstPoll.resolve({ status: 'pending' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(PAIRING_POLL_MS)
    expect(server.pairingPoll).toHaveBeenCalledTimes(2)
  })

  it('surfaces a start or poll error and stops polling', async () => {
    server.pairingStart.mockRejectedValueOnce(new ApiError('network', 'Offline'))
    await hive.beginPairing('Phone')
    expect(hive.pairingStarting).toBe(false)
    expect(hive.pairing).toBeNull()
    expect(hive.pairingError).toBe('Offline')

    server.pairingPoll.mockRejectedValueOnce(new ApiError('storage', 'Keystore locked'))
    await hive.beginPairing('Phone')
    await vi.advanceTimersByTimeAsync(PAIRING_POLL_MS)
    expect(hive.pairing).toBeNull()
    expect(hive.pairingError).toBe('Keystore locked')
    await vi.advanceTimersByTimeAsync(PAIRING_POLL_MS * 2)
    expect(server.pairingPoll).toHaveBeenCalledTimes(1)
  })

  it('keeps waiting through transient network and HTTP errors and notifies Android on approval', async () => {
    const paired = vi.fn()
    vi.stubGlobal('__hivePhone', { paired })
    server.pairingPoll
      .mockRejectedValueOnce(new ApiError('network', 'Offline'))
      .mockRejectedValueOnce(new ApiError('http', 'HTTP 502'))
      .mockRejectedValueOnce(new ApiError('setup_http', 'HTTP 503'))
      .mockResolvedValueOnce({ status: 'approved', scope: 'triage', label: 'Phone' })

    await hive.beginPairing('Phone')
    hive.goHome()

    await vi.advanceTimersByTimeAsync(PAIRING_POLL_MS * 3)
    expect(hive.pairing).toEqual(started)
    expect(hive.pairingError).toBeNull()

    server.deviceStatus.mockResolvedValue({ paired: true, scope: 'triage', label: 'Phone' })
    await vi.advanceTimersByTimeAsync(PAIRING_POLL_MS)
    expect(paired).toHaveBeenCalledTimes(1)
    expect(hive.pairing).toBeNull()
    expect(hive.pairingError).toBeNull()
    expect(hive.device).toEqual({ paired: true, scope: 'triage', label: 'Phone' })
  })

  it('cancels an in-flight pairingStart when refresh observes the device is already paired', async () => {
    const start = later<typeof started>()
    server.pairingStart.mockReturnValueOnce(start.promise)
    const pending = hive.beginPairing('Phone')
    expect(hive.pairingStarting).toBe(true)

    server.deviceStatus.mockResolvedValue({ paired: true, scope: 'triage', label: 'Owner' })
    await hive.refresh()
    expect(hive.pairingStarting).toBe(false)

    start.resolve(started)
    expect(await pending).toBe(false)
    expect(hive.pairing).toBeNull()
    await vi.advanceTimersByTimeAsync(PAIRING_POLL_MS * 2)
    expect(server.pairingPoll).not.toHaveBeenCalled()
  })
})

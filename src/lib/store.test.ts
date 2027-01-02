// The inbox against a network that is slow or drops: what shows must be the
// newest answer, and it must catch up by itself once the server answers again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const server = vi.hoisted(() => ({
  triage: vi.fn(), changes: vi.fn(), deviceStatus: vi.fn(), signingStatus: vi.fn(),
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

const inbox = (revision: number, needsYou = 0) =>
  ({ revision, generatedAt: '', needsYou, counts: {}, threads: [], channels: [] }) as unknown as TriagePayload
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
  hive.signing = { saved: false, pubkey: null }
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

describe('Android notifications when nothing needs you', () => {
  it('clears notifications when a live refresh reaches zero, and not while work remains', async () => {
    const clearNotifications = vi.fn()
    const needsYou = vi.fn()
    vi.stubGlobal('__hivePhone', { clearNotifications, needsYou })

    server.triage.mockResolvedValueOnce(inbox(1, 2))
    await hive.refresh()
    expect(clearNotifications).not.toHaveBeenCalled()

    server.triage.mockResolvedValueOnce(inbox(2, 0))
    await hive.refresh()
    expect(clearNotifications).toHaveBeenCalledTimes(1)
  })

  it('does not clear notifications on a superseded zero response or a failed refresh', async () => {
    const clearNotifications = vi.fn()
    const needsYou = vi.fn()
    vi.stubGlobal('__hivePhone', { clearNotifications, needsYou })

    const slow = later<TriagePayload>()
    server.triage.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(inbox(2, 1))
    const first = hive.refresh()
    await vi.advanceTimersByTimeAsync(0)
    await hive.refresh()
    slow.resolve(inbox(1, 0))
    await first
    expect(clearNotifications).not.toHaveBeenCalled()

    server.triage.mockRejectedValueOnce(offline())
    await hive.refresh()
    expect(clearNotifications).not.toHaveBeenCalled()
  })
})

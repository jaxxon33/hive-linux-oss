import { describe, expect, it } from 'vitest'
import { clearInbox, INBOX_MAX_AGE_MS, loadInbox, saveInbox } from './inbox-cache'
import type { TriagePayload } from './types'

const memory = () => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), size: () => m.size }
}
const payload = { revision: 1, generatedAt: '2026-12-04T00:00:00Z', needsYou: 0, counts: {}, threads: [], channels: [] } as unknown as TriagePayload
const NOW = Date.parse('2026-12-04T08:00:00Z')

describe('saved inbox', () => {
  it('returns the inbox only for the same key', () => {
    const s = memory()
    saveInbox(s, 'k1', payload, NOW)
    expect(loadInbox(s, 'k1', NOW + 1000)).toEqual({ payload, savedAt: NOW })
    expect(loadInbox(s, 'k2', NOW)).toBeNull()
    expect(s.size()).toBe(0) // a mismatch removes it
  })
  it('saves nothing usable without a key', () => {
    const s = memory()
    saveInbox(s, 'k1', payload, NOW)
    expect(loadInbox(s, null, NOW)).toBeNull()
    expect(s.size()).toBe(0)
  })
  it('drops an inbox older than seven days or from the future', () => {
    const s = memory()
    saveInbox(s, 'k1', payload, NOW)
    expect(loadInbox(s, 'k1', NOW + INBOX_MAX_AGE_MS)).not.toBeNull()
    expect(loadInbox(s, 'k1', NOW + INBOX_MAX_AGE_MS + 1)).toBeNull()
    saveInbox(s, 'k1', payload, NOW)
    expect(loadInbox(s, 'k1', NOW - 1)).toBeNull()
  })
  it('ignores and removes a broken entry, and clears on request', () => {
    const s = memory()
    s.setItem('hive.inbox.v1', '{not json')
    expect(loadInbox(s, 'k1', NOW)).toBeNull()
    expect(s.size()).toBe(0)
    saveInbox(s, 'k1', payload, NOW)
    clearInbox(s)
    expect(loadInbox(s, 'k1', NOW)).toBeNull()
  })

  it('caps saved threads and trims progressively when storage quota is tight', () => {
    const bigThreads = Array.from({ length: 300 }, (_, i) => ({
      rootId: `r${i}`,
      channelId: 'c1',
      channelName: 'general',
      snippet: 'x'.repeat(80),
      lastAt: '2026-12-26T00:00:00Z',
      count: 1,
      status: 'waiting' as const,
    }))
    let savedValue: string | null = null
    const tightStorage = {
      getItem: () => savedValue,
      setItem: (_k: string, v: string) => {
        if (v.length > 20_000) throw new Error('QuotaExceededError')
        savedValue = v
      },
      removeItem: () => { savedValue = null },
    }
    const payload = { threads: bigThreads } as unknown as Parameters<typeof saveInbox>[2]
    saveInbox(tightStorage, 'k1', payload, 1_000)
    const loaded = loadInbox(tightStorage, 'k1', 1_000)
    expect(loaded).not.toBeNull()
    expect(loaded!.payload.threads.length).toBeLessThanOrEqual(80)
    expect(loaded!.payload.threads.length).toBeGreaterThan(0)
  })
})

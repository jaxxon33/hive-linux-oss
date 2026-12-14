import { describe, expect, it } from 'vitest'
import { quotaFor, tileRing } from './agent-ring'
import type { AgentQuota } from './types'

const NOW = Date.parse('2026-12-13T12:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()
const quota = (over: Partial<AgentQuota> = {}): AgentQuota => ({
  pubkey: 'a'.repeat(64),
  pool: 'claude',
  poolTitle: 'Claude',
  free: false,
  left: 94,
  blocked: false,
  resetsAt: iso(NOW + 4 * 86_400_000),
  small: false,
  ...over,
})

describe('agent tile ring', () => {
  it('shows the share of the pool left, with when it resets', () => {
    const ring = tileRing(quota(), NOW)
    expect(ring).toEqual({ kind: 'used', fraction: expect.closeTo(0.06, 6), pace: null, label: 'Claude: 6% used, resets in 4d 0h' })
    expect(tileRing(quota({ left: 140, resetsAt: null }), NOW)).toEqual({ kind: 'used', fraction: 0, pace: null, label: 'Claude: 0% used' })
    expect(tileRing(quota({ small: true, left: 100, resetsAt: null }), NOW)?.label).toBe('Claude (small pool): 0% used')
  })

  it('puts the pace tick at how far through the window we are', () => {
    // A week with 4 days to go: 3/7 of the way through.
    const ring = tileRing(quota({ windowSeconds: 7 * 86_400 }), NOW)
    expect(ring?.kind === 'used' && ring.pace).toBeCloseTo(3 / 7, 3)
    // No window length (an older server) or no reset time: no tick.
    const noReset = tileRing(quota({ windowSeconds: 7 * 86_400, resetsAt: null }), NOW)
    expect(noReset?.kind === 'used' && noReset.pace).toBeNull()
  })
  it('turns red while the pool is blocked, until its reset', () => {
    const blocked = quota({ blocked: true, left: 0, resetsAt: iso(NOW + 130 * 60_000) })
    expect(tileRing(blocked, NOW)).toEqual({ kind: 'blocked', label: 'Claude: out of quota, back in 2h 10m' })
    expect(tileRing(blocked, NOW + 131 * 60_000)).toBeNull()
    expect(tileRing(quota({ blocked: true, resetsAt: null }), NOW)).toEqual({ kind: 'blocked', label: 'Claude: out of quota' })
  })
  it('has no ring for local models, unknown readings or agents without a pool', () => {
    expect(tileRing(quota({ free: true, left: null }), NOW)).toBeNull()
    expect(tileRing(quota({ left: null }), NOW)).toBeNull()
    expect(tileRing(undefined, NOW)).toBeNull()
  })
  it('finds an agent by pubkey in any case', () => {
    const agents = [quota()]
    expect(quotaFor(agents, 'A'.repeat(64))).toBe(agents[0])
    expect(quotaFor(agents, 'b'.repeat(64))).toBeUndefined()
    expect(quotaFor(undefined, 'a'.repeat(64))).toBeUndefined()
  })
})

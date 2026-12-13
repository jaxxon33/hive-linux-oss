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
    expect(tileRing(quota(), NOW)).toEqual({ kind: 'left', fraction: 0.94, label: 'Claude: 94% left, resets in 4d 0h' })
    expect(tileRing(quota({ left: 140, resetsAt: null }), NOW)).toEqual({ kind: 'left', fraction: 1, label: 'Claude: 100% left' })
    expect(tileRing(quota({ small: true, left: 100, resetsAt: null }), NOW)?.label).toBe('Claude (small pool): 100% left')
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

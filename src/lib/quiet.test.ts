import { describe, expect, it } from 'vitest'
import { splitQuiet } from './quiet'
import type { TriageChannel } from './types'

const NOW = Date.parse('2026-10-11T00:00:00Z')
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString()
const channel = (id: string, lastAt: string) => ({ channelId: id, lastAt }) as TriageChannel

describe('splitQuiet', () => {
  it('groups quiet projects idle for 7+ days', () => {
    const cs = [channel('a', daysAgo(1)), channel('b', daysAgo(8)), channel('c', daysAgo(30)), channel('d', daysAgo(9))]
    const out = splitQuiet(cs, (c) => c.channelId !== 'd', NOW)
    expect(out.active.map((c) => c.channelId)).toEqual(['a', 'd'])
    expect(out.quiet.map((c) => c.channelId)).toEqual(['b', 'c'])
  })
  it('leaves a single idle project in place', () => {
    const cs = [channel('a', daysAgo(1)), channel('b', daysAgo(8))]
    expect(splitQuiet(cs, () => true, NOW)).toEqual({ active: cs, quiet: [] })
  })
})

import { render } from 'svelte/server'
import { describe, expect, it } from 'vitest'
import AgentTile from './AgentTile.svelte'
import type { TileRing } from '../lib/agent-ring'

function tile(ring: TileRing | null, working = true) {
  return render(AgentTile, {
    props: { pubkey: 'a'.repeat(64), title: 'Agent', testId: 'agent', selected: true, working, ring, onclick: () => {} },
  }).body
}

describe('agent activity and quota', () => {
  it('keeps the same quota arc and pace tick when work starts', () => {
    const ring: TileRing = { kind: 'used', fraction: 0.28, pace: 0.5, label: 'Pool: 28% used' }
    const busy = tile(ring)
    expect(busy).toContain('aria-label="Agent, Working, Pool: 28% used"')
    expect(busy).toContain('aria-pressed="true"')
    expect(busy).toContain('title="Pool: 28% used"')
    expect(busy).not.toContain('data-testid="agent-quota-tooltip"')
    expect(busy).toContain('data-testid="pace-tick"')
    expect(busy.match(/<svg.*?<\/svg>/s)?.[0]).toEqual(tile(ring, false).match(/<svg.*?<\/svg>/s)?.[0])
  })

  it('keeps a blocked ring full without a pace tick', () => {
    const busy = tile({ kind: 'blocked', label: 'Pool: out of quota' })
    expect(busy).toContain('aria-label="Agent, Working, Pool: out of quota"')
    expect(busy).toContain('stroke-dasharray="100 0"')
    expect(busy).not.toContain('pace-tick')
  })

  it('shows activity without inventing a quota for an unmetered agent', () => {
    expect(tile(null)).toContain('aria-label="Agent, Working"')
    expect(tile(null)).not.toContain('<svg')
    expect(tile(null, false)).not.toContain('agent-working')
  })
})

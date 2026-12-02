import { describe, expect, it } from 'vitest'
import { withHostedAgents } from './project-agents'

describe('withHostedAgents', () => {
  it('adds hosted agents missing from the directory', () => {
    const listed = 'a'.repeat(64), hosted = 'c'.repeat(64)
    const out = withHostedAgents([{ pubkey: listed, title: 'Listed' }], [
      { pubkey: listed.toUpperCase(), name: 'Duplicate' },
      { pubkey: 'bad', name: 'Broken' },
      { pubkey: hosted.toUpperCase(), name: 'Helper' },
    ])
    expect(out.map((a) => a.pubkey)).toEqual([listed, hosted])
    expect(out.map((a) => a.title)).toEqual(['Listed', 'Helper'])
  })
  it('keeps the directory unchanged without hosted agents', () => {
    expect(withHostedAgents([{ pubkey: 'a'.repeat(64), title: 'A' }])).toHaveLength(1)
  })
})

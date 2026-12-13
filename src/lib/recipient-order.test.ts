import { describe, expect, it } from 'vitest'
import { recipientCounts, recipientUses, recordRecipients, sortRecipients } from './recipient-order'

function memory() {
  const data = new Map<string, string>()
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) }
}

describe('recipient order', () => {
  it('puts the most-sent agents first, then A–Z', () => {
    const items = [{ pubkey: 'c', title: 'Cursor' }, { pubkey: 'a', title: 'alpha' }, { pubkey: 'b', title: 'Bee' }]
    expect(sortRecipients(items, {}).map((i) => i.title)).toEqual(['alpha', 'Bee', 'Cursor'])
    expect(sortRecipients(items, { c: 2, b: 1 }).map((i) => i.title)).toEqual(['Cursor', 'Bee', 'alpha'])
  })
  it('prefers the server counts and falls back to this device', () => {
    const storage = memory()
    recordRecipients(['a'], storage)
    expect(recipientCounts({ b: 3 }, storage)).toEqual({ b: 3 })
    expect(recipientCounts({}, storage)).toEqual({ a: 1 })
    expect(recipientCounts(null, storage)).toEqual({ a: 1 })
  })
  it('counts each recipient once per send', () => {
    const storage = memory()
    recordRecipients(['A', 'a', 'b'], storage)
    recordRecipients(['a'], storage)
    expect(recipientUses(storage)).toEqual({ a: 2, b: 1 })
  })
})

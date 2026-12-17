import { describe, expect, it } from 'vitest'
import { addablePeople, type Person } from './tools'

const person = (pubkey: string, label: string | null, isAgent = true): Person => ({ pubkey, role: 'member', label, isAgent })

describe('addablePeople', () => {
  it('lists only people outside the project, excluding yourself, by name', () => {
    const people = [person('c', 'charlie'), person('a', 'Alpha'), person('me', 'Owner', false), person('b', 'Bravo')]
    const roster = [{ pubkey: 'b' }]
    expect(addablePeople(people, roster, 'me').map((p) => p.pubkey)).toEqual(['a', 'c'])
  })
  it('is empty when everyone is already in the project', () => {
    expect(addablePeople([person('a', 'A')], [{ pubkey: 'a' }], null)).toEqual([])
  })
})

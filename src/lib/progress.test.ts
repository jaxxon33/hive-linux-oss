import { describe, expect, it } from 'vitest'
import { isOwner, itemKey, latestReply, progressTone, threadItemsFromRead, type ThreadItem } from './progress'
import type { ThreadEvent, ThreadRead } from './types'

const OWNER = 'owner-key'

const post = (id: string, label: string, content: string): ThreadEvent => ({
  id, label, content, pubkey: label === 'Owner' ? OWNER : label, createdAt: '2026-10-15T03:00:00Z', mentionsOwner: false,
})
const shape = (items: ThreadItem[]) =>
  items.map((i) => (i.kind === 'message' ? i.event.id : `${i.card.agent}:${i.card.replies.map((r) => r.id).join(',')}:${i.card.state}`))

describe('progress cards', () => {
  it('resolves server-parsed items against events', () => {
    const read: ThreadRead = {
      ownerPubkey: OWNER,
      events: [
        post('ask', 'Owner', '@Sol build it'),
        post('a', 'Sol', 'On it'),
        post('nudge', 'Owner', '@Sol progress?'),
        post('b', 'Sol', 'Built.\nStatus: review'),
        post('after', 'Sol', 'One more thing'),
      ],
      items: [
        { kind: 'message', eventId: 'ask' },
        { kind: 'message', eventId: 'nudge' },
        { kind: 'card', card: { agent: 'Sol', replyIds: ['a', 'b'], state: 'review', approval: { action: 'Ship it', decision: null, superseded: false } } },
        { kind: 'message', eventId: 'after' },
      ],
    }
    const items = threadItemsFromRead(read)
    expect(shape(items)).toEqual(['ask', 'nudge', 'Sol:a,b:review', 'after'])
    const cardItem = items[2]
    expect(cardItem.kind).toBe('card')
    if (cardItem.kind === 'card') {
      expect(latestReply(cardItem.card).id).toBe('b')
      expect(itemKey(cardItem)).toBe('b')
      expect(cardItem.card.approval?.action).toBe('Ship it')
    }
  })

  it('falls back to flat messages when an older server omits items', () => {
    const read: ThreadRead = {
      ownerPubkey: OWNER,
      events: [post('ask', 'Owner', '@Sol go'), post('a', 'Sol', 'Done.\nStatus: done')],
    }
    expect(shape(threadItemsFromRead(read))).toEqual(['ask', 'a'])
    expect(threadItemsFromRead(null)).toEqual([])
  })

  it('maps card states to tones and matches owner by key', () => {
    expect(progressTone('done')).toBe('done')
    expect(progressTone('inProgress')).toBe('inFlight')
    expect(progressTone('question')).toBe('fresh')
    expect(progressTone('review')).toBe('fresh')
    expect(isOwner({ ...post('ask', 'Someone', 'hi'), pubkey: OWNER.toUpperCase() }, OWNER)).toBe(true)
    expect(isOwner({ ...post('ask', 'Owner', 'hi'), pubkey: 'other' }, OWNER)).toBe(false)
    expect(isOwner(post('ask', 'Owner', 'hi'), null)).toBe(false)
  })
})

import { describe, expect, it } from 'vitest'
import { mentions, progressStatus, threadItems, type ThreadItem } from './progress'
import type { ThreadEvent } from './types'

const post = (id: string, label: string, content: string): ThreadEvent => ({
  id, label, content, pubkey: label === 'Paul' ? undefined : label, createdAt: '2026-10-15T03:00:00Z', mentionsOwner: false,
})
const shape = (items: ThreadItem[]) =>
  items.map((i) => (i.kind === 'message' ? i.event.id : `${i.card.agent}:${i.card.replies.map((r) => r.id).join(',')}:${i.card.state}`))

describe('progress cards', () => {
  it('reads the status line', () => {
    expect(progressStatus('Fixed it.\n\nStatus: done\n')).toBe('done')
    expect(progressStatus('OK to merge?\n**Status:** review')).toBe('review')
    expect(progressStatus('Which one?\nstatus: Question.')).toBe('question')
    expect(progressStatus('Status: done\nbut more text after')).toBeNull()
    expect(progressStatus('Status: working')).toBeNull()
    expect(progressStatus('')).toBeNull()
  })

  it('needs the whole agent name in a mention', () => {
    expect(mentions('@claude-opus you building?', 'Claude-Opus')).toBe(true)
    expect(mentions('@Claude-Opus2 hi', 'Claude-Opus')).toBe(false)
    expect(mentions('email paul@Sol.com', 'Sol')).toBe(false)
  })

  it("gathers an agent's replies to a mention until its status line", () => {
    expect(shape(threadItems([
      post('ask', 'Paul', '@Sol build it'),
      post('a', 'Sol', 'On it'),
      post('nudge', 'Paul', '@Sol progress?'),
      post('b', 'Sol', 'Built.\nStatus: review'),
      post('after', 'Sol', 'One more thing'),
    ]))).toEqual(['ask', 'nudge', 'Sol:a,b:review', 'after'])
  })

  it('keeps one card per agent, and open cards stay in progress', () => {
    expect(shape(threadItems([
      post('ask', 'Paul', '@Sol @Cursor thoughts?'),
      post('c', 'Cursor', 'Yes.\nStatus: done'),
      post('s', 'Sol', 'Looking'),
    ]))).toEqual(['ask', 'Cursor:c:done', 'Sol:s:inProgress'])
  })

  it('leaves replies nobody asked for as messages', () => {
    expect(shape(threadItems([
      post('root', 'Fizz', 'Heads up.\nStatus: done'),
      post('ask', 'Paul', '@Sol see above'),
      post('f', 'Fizz', 'Also this'),
    ]))).toEqual(['root', 'ask', 'f'])
  })

  it('shows every event exactly once', () => {
    const events = Array.from({ length: 20 }, (_, i) =>
      i % 3 === 0 ? post(`p${i}`, 'Paul', '@Sol go') : post(`s${i}`, 'Sol', i % 4 === 0 ? 'x\nStatus: done' : 'x'))
    const ids = threadItems(events).flatMap((i) => (i.kind === 'message' ? [i.event.id] : i.card.replies.map((r) => r.id)))
    expect(new Set(ids)).toEqual(new Set(events.map((e) => e.id)))
    expect(ids).toHaveLength(events.length)
  })
})

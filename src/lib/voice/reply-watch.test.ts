// Ported from the iPhone app's AgentReplyWatchTests.swift.
import { expect, it } from 'vitest'
import type { ThreadEvent } from '../types'
import { RememberedIds, watchDecision, type ReplyWatch } from './reply-watch'

const sentAt = Date.parse('2026-11-27T03:00:00Z')
const at = (seconds: number) => sentAt + seconds * 1000
const event = (id: string, pubkey: string | null, seconds: number, content: string, more: Partial<ThreadEvent> = {}): ThreadEvent =>
  ({ id, pubkey, label: pubkey ?? 'Owner', createdAt: new Date(at(seconds)).toISOString(), content, mentionsOwner: false, ...more })
const sol = { pubkey: 'sol', name: 'Sol' }
const codex = { pubkey: 'codex', name: 'Codex' }
const watch = (more: Partial<ReplyWatch> = {}): ReplyWatch =>
  ({ channelId: 'c', rootId: 'sent', sentEventId: 'sent', sentAt, agents: [sol], voiceThread: false, ...more })
const sent = event('sent', null, 0, '@Sol hi')

/** e.g. "answer a play", "progress p", "waiting". */
function decide(events: ThreadEvent[], seconds: number, { w = watch(), working = [] as string[], handled = [] as string[] } = {}) {
  const d = watchDecision(w, events, (p) => working.includes(p), new Set(handled), at(seconds))
  return [d.is, 'reply' in d ? d.reply.id : '', d.is === 'answer' && d.autoPlay ? 'play' : ''].filter(Boolean).join(' ')
}

it('waits for the agent', () => {
  expect(decide([sent], 10)).toBe('waiting')
})

it('plays a post with a Status line at once in a new thread', () => {
  expect(decide([sent, event('a', 'SOL', 5, 'Done.\n\nStatus: done')], 6, { working: ['sol'] })).toBe('answer a play')
})

it('shows progress without speaking it', () => {
  expect(decide([sent, event('p', 'sol', 5, 'Picked up, checking.')], 120, { working: ['sol'] })).toBe('progress p')
})

it('takes a plain reply once the agent is quiet', () => {
  const events = [sent, event('p', 'sol', 5, 'Yes, it works.')]
  expect([decide(events, 10), decide(events, 30)]).toEqual(['progress p', 'answer p play'])
})

it('prefers the Status post to earlier progress', () => {
  expect(decide([sent, event('p', 'sol', 5, 'On it.'), event('a', 'sol', 60, 'Here.\nStatus: question')], 61, { working: ['sol'] })).toBe('answer a play')
})

it('ignores other people and earlier posts', () => {
  const events = [event('old', 'sol', -60, 'Earlier.\nStatus: done'), sent, event('x', 'neon', 5, 'Not me.\nStatus: done')]
  expect(decide(events, 100, { w: watch({ rootId: 'root' }) })).toBe('waiting')
})

it('waits for Play in an older thread, unless the post is clearly for the owner', () => {
  const w = watch({ rootId: 'root' })
  const answer = (more: Partial<ThreadEvent> = {}) => [sent, event('a', 'sol', 5, 'Ok.\nStatus: done', more)]
  expect(decide(answer(), 6, { w })).toBe('answer a')
  expect(decide(answer({ mentionsOwner: true }), 6, { w })).toBe('answer a play')
  expect(decide(answer({ replyTo: 'sent' }), 6, { w })).toBe('answer a play')
  expect(decide(answer(), 6, { w: { ...w, voiceThread: true } })).toBe('answer a play')
})

it('finishes once every agent has answered', () => {
  const w = watch({ agents: [sol, codex] })
  const events = [sent, event('a', 'sol', 5, 'Ok.\nStatus: done'), event('b', 'codex', 8, 'Me too.\nStatus: done')]
  expect([[], ['a'], ['a', 'b']].map((handled) => decide(events, 9, { w, handled }))).toEqual(['answer a play', 'answer b play', 'finished'])
})

it('goes by time until the sent message shows up', () => {
  expect(decide([event('old', 'sol', -60, 'Earlier.\nStatus: done'), event('a', 'sol', 3, 'New.\nStatus: done')], 4)).toBe('answer a play')
})

it('stops after half an hour', () => {
  expect(decide([], 31 * 60)).toBe('finished')
})

it('remembers the newest fifty ids, and survives a full or broken store', () => {
  let stored: string | null = null
  const ids = new RememberedIds('k', () => ({ getItem: () => stored, setItem: (_, value) => { stored = value } }))
  for (let n = 0; n < 51; n++) ids.set(`r${n}`)
  expect([ids.has('r0'), ids.has('r1'), ids.has('r50')]).toEqual([false, true, true])
  ids.set('r50', false)
  expect(ids.has('r50')).toBe(false)
  stored = '{'
  expect(ids.has('r1')).toBe(false)
  const full = new RememberedIds('k', () => { throw Error('no storage') })
  full.set('a')
  expect(full.has('a')).toBe(false)
})

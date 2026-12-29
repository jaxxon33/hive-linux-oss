// Ported from the iPhone app's VoiceConversationTests.swift.
import { beforeEach, describe, expect, it } from 'vitest'
import { saysSend, snoozeChoice, voiceCommand, VoiceConversation, type VoiceEffect } from './conversation'
import type { VoiceItem } from './report'

const item = (rootId: string, more: Partial<VoiceItem> = {}): VoiceItem => ({
  rootId, channelId: 'c1', lastId: `e-${rootId}`, lastAt: '2026-10-14T00:00:00Z', who: 'Codex', place: 'ui', kind: 'question',
  ask: 'Should I ship it?', waited: '2 hours', urgency: 'ask', ...more,
})
const codex = { pubkey: 'pk-codex', name: 'Codex', title: 'Codex' }

let c: VoiceConversation
let fx: VoiceEffect[]
beforeEach(() => {
  let n = 0
  c = new VoiceConversation(() => `id${++n}`)
  fx = []
})

const listening = () => fx.flatMap((e) => (e.do === 'speak' && e.listen ? [e.listen] : []))[0]
const spoken = () => fx.flatMap((e) => (e.do === 'speak' ? [e.text] : [])).join(' ')
const sends = () => fx.flatMap((e) => (e.do === 'send' ? [e.request] : []))
const acts = () => fx.flatMap((e) => (e.do === 'act' ? [e.request] : []))
const start = (...items: VoiceItem[]) => (fx = c.handle({ type: 'start', items }))
/** Answer whatever it is listening for. */
const say = (text: string) => (fx = c.handle({ type: 'heard', text, turn: listening().turn }))
const acted = (outcome: 'confirmed' | 'stale' | 'uncertain' | 'failed', message: string, requestId = acts()[0].requestId) =>
  (fx = c.handle({ type: 'acted', requestId, outcome, message }))
/** Start, reply and dictate, up to the read-back. */
function readBack(...items: VoiceItem[]) {
  start(...items)
  say('reply')
  fx = c.handle({ type: 'recipient', found: codex, rootId: items[0].rootId })
  say('Yes, ship it on Friday')
}

describe('report and navigation', () => {
  it('says how many there are, then the first one, and listens', () => {
    start(item('a'), item('b', { kind: 'done', urgency: 'done' }))
    expect(spoken()).toContain('2 things need you')
    expect(spoken()).toContain('Number 1 of 2')
    expect(listening().mode).toBe('command')
  })

  it('ends when nothing needs the owner', () => {
    expect(start()).toEqual([{ do: 'speak', text: 'Nothing needs you right now.' }, { do: 'end', reason: 'empty' }])
    expect(c.finished).toBe(true)
  })

  it('moves through the list', () => {
    start(item('a'), item('b'), item('c'))
    say('next')
    expect(spoken()).toContain('Number 2 of 3')
    say('next please')
    expect(c.current?.rootId).toBe('c')
    say('next')
    expect([c.current?.rootId, spoken().includes('last one')]).toEqual(['c', true])
    say('previous')
    say('say that again')
    expect([c.current?.rootId, spoken().includes('Number 2 of 3')]).toEqual(['b', true])
  })

  it('opens a thread and ends', () => {
    start(item('a'))
    expect(say('open')).toEqual([{ do: 'open', rootId: 'a' }, { do: 'end', reason: 'opened' }])
  })

  it('stops', () => {
    start(item('a'))
    expect(say("that's all").at(-1)).toEqual({ do: 'end', reason: 'cancelled' })
  })

  it('asks again once, then stops', () => {
    start(item('a'))
    say('banana')
    expect(listening().mode).toBe('command')
    say('next reply') // Two commands is not a command.
    expect(fx.at(-1)).toEqual({ do: 'end', reason: 'unrecognised' })
  })

  it('understands short commands only', () => {
    expect(voiceCommand('Settle.')).toEqual({ command: 'settle' })
    expect(voiceCommand('Set')).toEqual({ command: 'settle' })
    expect(voiceCommand('snooze until tomorrow')).toEqual({ command: 'snooze', preset: 'tomorrow' })
    expect(voiceCommand('Snooze for an hour')).toEqual({ command: 'snooze', preset: '1h' })
    expect(voiceCommand('snooze')).toEqual({ command: 'snooze', preset: null })
    for (const text of ['snooze tomorrow or monday', 'I think we should probably settle this thing later on today', "I'm all set", '', 'constructor']) {
      expect(voiceCommand(text)).toBeNull()
    }
  })
})

describe('settle and snooze', () => {
  it.each(["don't settle", 'not settled', 'please do not snooze tomorrow', 'snooze two hours', 'snooze for half an hour'])(
    'does not act on "%s"', (text) => {
      start(item('a'))
      say(text)
      expect(acts()).toEqual([])
      expect(listening().mode).toBe('command')
    })

  it.each(['not tomorrow', 'cancel Monday', 'two hours', 'one hour or tomorrow'])(
    'drops an unclear snooze choice "%s"', (text) => {
      start(item('a'))
      say('snooze')
      say(text)
      expect(acts()).toEqual([])
      expect(listening().mode).toBe('command')
    })

  it('still understands polite requests and a specific snooze choice', () => {
    expect(snoozeChoice('snooze tomorrow')).toBe('tomorrow')
    expect(voiceCommand('Please settle this one.')).toEqual({ command: 'settle' })
    expect(voiceCommand('Snooze it until Monday, please.')).toEqual({ command: 'snooze', preset: 'monday' })
    start(item('a'))
    say('snooze')
    say('for 1 hour please')
    expect(acts()[0].preset).toBe('1h')
  })

  it('asks once, and the item goes only when the server confirms', () => {
    start(item('a'), item('b'))
    say('settle')
    const [request] = acts()
    expect([acts().length, request.preset, request.item.rootId, c.items.length]).toEqual([1, null, 'a', 2])
    acted('confirmed', 'Settled')
    expect(c.items.map((i) => i.rootId)).toEqual(['b'])
    expect(spoken()).toMatch(/^Settled\. Codex in ui/)
    // The same answer twice must not remove another item.
    expect(acted('confirmed', 'Settled', request.requestId)).toEqual([])
    expect(c.items.length).toBe(1)
  })

  it('finishes after the last one', () => {
    start(item('a'))
    say('settle')
    expect(acted('confirmed', 'Settled').at(-1)).toEqual({ do: 'end', reason: 'finished' })
  })

  it('asks which snooze, and an unclear answer does not snooze', () => {
    start(item('a'))
    say('snooze')
    expect([listening().mode, spoken()]).toEqual(['snoozeChoice', 'Snooze for 1 hour, tomorrow, or Monday?'])
    say('monday')
    expect(acts()[0].preset).toBe('monday')
    acted('failed', 'No.')
    say('snooze')
    say('next week sometime')
    expect([acts(), c.phase]).toEqual([[], 'command'])
    say('snooze tomorrow')
    expect(acts()[0].preset).toBe('tomorrow')
  })

  it('ignores speech while it is working', () => {
    start(item('a'))
    const { turn } = listening()
    say('settle')
    expect(c.handle({ type: 'heard', text: 'settle', turn })).toEqual([])
    expect(c.handle({ type: 'heard', text: 'settle', turn: turn + 1 })).toEqual([])
  })

  it('reads the list again after an unclear result, and never repeats the action', () => {
    start(item('a'), item('b'))
    say('settle')
    acted('uncertain', 'Not confirmed. Check the list, then choose again.')
    expect([fx.at(-1), acts(), c.items.length]).toEqual([{ do: 'refresh' }, [], 2])
    fx = c.handle({ type: 'refreshed', items: [item('b'), item('a', { lastId: 'e-new' })] })
    expect(acts()).toEqual([])
    expect(spoken()).toMatch(/^Here is where things stand\./)
    expect([c.current?.lastId, listening().mode]).toEqual(['e-new', 'command'])
  })

  it('ends when the list cannot be read again', () => {
    start(item('a'))
    say('snooze one hour')
    acted('stale', 'That thread changed. Nothing was done.')
    expect(fx.at(-1)).toEqual({ do: 'refresh' })
    fx = c.handle({ type: 'refreshed', items: null })
    expect(fx.at(-1)).toEqual({ do: 'end', reason: 'finished' })
  })
})

describe('reply', () => {
  it('is read back word for word, with who it goes to', () => {
    readBack(item('a'))
    expect(spoken()).toContain('Your reply to Codex: Yes, ship it on Friday.')
    expect([listening().mode, sends()]).toEqual(['confirm', []])
  })

  it.each(['send', 'Send it.', 'yes', 'Yes, send it', 'yes please'])('is sent by "%s"', (phrase) => {
    readBack(item('a'))
    say(phrase)
    expect(sends()).toEqual([{ draftId: 'id1', item: item('a'), recipient: codex, text: 'Yes, ship it on Friday' }])
  })

  it.each(['banana', 'yes but change it', 'maybe', 'no', 'sent', 'yes yes yes please send', '', "don't send it", 'do not send'])('is cancelled by "%s"', (phrase) => {
    expect(saysSend(phrase)).toBe(false)
    readBack(item('a'))
    say(phrase)
    expect([sends(), c.draft, c.phase]).toEqual([[], null, 'command'])
    expect(spoken()).toContain('Nothing was sent')
  })

  it('is cancelled by silence, wherever it falls', () => {
    readBack(item('a'))
    fx = c.handle({ type: 'silence', turn: listening().turn })
    expect([sends(), fx.at(-1), c.draft]).toEqual([[], { do: 'end', reason: 'timedOut' }, null])
  })

  it('is dropped by an interruption, and a late "send" does nothing', () => {
    readBack(item('a'))
    const { turn } = listening()
    expect(c.handle({ type: 'interrupted' })).toEqual([{ do: 'end', reason: 'interrupted' }])
    expect(c.draft).toBeNull()
    expect(c.handle({ type: 'heard', text: 'send', turn })).toEqual([])
    expect(c.handle({ type: 'start', items: [item('a')] })).toEqual([])
  })

  it('is dropped by Stop', () => {
    readBack(item('a'))
    expect(c.handle({ type: 'stop' })).toEqual([{ do: 'end', reason: 'cancelled' }])
    expect(c.draft).toBeNull()
  })

  it('can be called off while dictating', () => {
    start(item('a'))
    say('reply')
    fx = c.handle({ type: 'recipient', found: codex, rootId: 'a' })
    expect(listening().mode).toBe('dictation')
    say('never mind')
    expect([c.draft, listening().mode]).toEqual([null, 'command'])
  })

  it('needs someone to reply to, in the thread that was asked about', () => {
    start(item('a'))
    say('reply')
    expect(c.handle({ type: 'recipient', found: codex, rootId: 'other' })).toEqual([])
    fx = c.handle({ type: 'recipient', found: null, rootId: 'a' })
    expect([spoken().includes("can't tell who to reply to"), c.phase]).toEqual([true, 'command'])
  })

  it('is handed over once, whatever is said next', () => {
    readBack(item('a'))
    const { turn } = listening()
    say('yes')
    for (const t of [turn, turn + 1]) {
      expect(c.handle({ type: 'heard', text: 'yes', turn: t })).toEqual([])
      expect(c.handle({ type: 'silence', turn: t })).toEqual([])
    }
    expect(c.phase).toBe('sending')
  })

  it('reports what happened to it', () => {
    readBack(item('a'), item('b'))
    say('send')
    expect(c.handle({ type: 'sent', draftId: 'someone-else', outcome: { result: 'sent' } })).toEqual([])
    fx = c.handle({ type: 'sent', draftId: 'id1', outcome: { result: 'sent' } })
    expect([spoken(), listening().mode, c.items.length]).toEqual(['Sent to Codex. What next?', 'command', 2])
    expect(c.handle({ type: 'sent', draftId: 'id1', outcome: { result: 'sent' } })).toEqual([])
    // Another reply to the same thread is a new one.
    say('reply')
    fx = c.handle({ type: 'recipient', found: codex, rootId: 'a' })
    say('Another one')
    say('send')
    expect(sends()[0]).toMatchObject({ draftId: 'id2', text: 'Another one' })
    fx = c.handle({ type: 'sent', draftId: 'id2', outcome: { result: 'failed', reason: "Couldn't reach Hive" } })
    expect(spoken()).toBe("Not sent. Couldn't reach Hive. What next?")
  })

  it('is never sent again after an unclear result', () => {
    readBack(item('a'))
    say('send')
    fx = c.handle({ type: 'sent', draftId: 'id1', outcome: { result: 'uncertain' } })
    expect([fx.at(-1), sends(), spoken().includes("won't send it again")]).toEqual([{ do: 'refresh' }, [], true])
    fx = c.handle({ type: 'refreshed', items: [item('a')] })
    expect([sends(), listening().mode]).toEqual([[], 'command'])
  })
})

it('ignores words from an earlier prompt', () => {
  start(item('a'), item('b'))
  const { turn } = listening()
  say('next')
  expect(c.handle({ type: 'heard', text: 'settle', turn })).toEqual([])
  expect(c.current?.rootId).toBe('b')
})

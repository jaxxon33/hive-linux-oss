import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api'
import type { TriagePayload, TriageThread } from '../types'
import { replyRecipient, sendReply, settleOrSnooze } from './actions'
import type { SnoozePreset } from './conversation'
import type { VoiceItem } from './report'

vi.mock('../api', () => ({ ApiError: class extends Error { constructor(public kind: string, message: string) { super(message) } }, api: {} }))

const item: VoiceItem = { rootId: 'root', channelId: 'c', lastId: 'last', lastAt: '2026-10-14T00:00:00Z', who: 'Codex', place: 'ui', kind: 'question', ask: '', waited: '', urgency: 'ask' }
type Row = Pick<TriageThread, 'status'> & Partial<TriageThread>
const list = (row?: Row) => ({ threads: row ? [{ rootId: 'root', lastId: 'last', lastAt: item.lastAt, ...row }] : [] }) as unknown as TriagePayload
const needsYou = list({ status: 'needs_you' })
const down = new ApiError('network', 'Network error: down')

/** A server whose list reads are `lists` in turn; an Error is a failed read. */
function server(lists: (TriagePayload | Error)[], more: Record<string, unknown> = {}) {
  const next = vi.fn(async () => {
    const reply = lists.shift()
    if (!reply || reply instanceof Error) throw reply ?? Error('read too often')
    return reply
  })
  return { triage: next, triageAction: vi.fn(async () => ({})), chatConfig: vi.fn(async () => ({ ownerPubkey: 'OWNER' })), members: vi.fn(),
    thread: vi.fn(), sendMessage: vi.fn(async () => ({ status: 'sent', eventId: 'e1' })), pendingAnswers: vi.fn(async () => ({})), ...more } as never
}
const run = (s: never, preset: SnoozePreset | null = null) => settleOrSnooze(s, { requestId: 'r', item, preset })
const called = (s: never) => (s as { triageAction: ReturnType<typeof vi.fn> }).triageAction.mock.calls

describe('settle and snooze', () => {
  it('settles the version that was heard, and says so once the server agrees', async () => {
    for (const after of [list(), list({ status: 'settled' }), list({ status: 'in_flight', lastId: 'newer' })]) {
      const s = server([needsYou, after])
      expect(await run(s)).toEqual({ outcome: 'confirmed', message: 'Settled' })
      expect(called(s)).toEqual([[{ action: 'settle', items: [{ rootId: 'root', upTo: 'last', upToAt: item.lastAt }] }]])
    }
  })

  it('snoozes, and says until when', async () => {
    const s = server([needsYou, list({ status: 'snoozed', snoozeUntil: '2026-10-16T09:00:00Z' })])
    const { outcome, message } = await run(s, 'tomorrow')
    expect([outcome, /^Snoozed\. Until \w+/.test(message)]).toEqual(['confirmed', true])
    expect(called(s)).toEqual([[{ action: 'snooze', rootIds: ['root'], preset: 'tomorrow' }]])
  })

  it('does nothing when the thread has moved on', async () => {
    for (const before of [list(), list({ status: 'snoozed' }), list({ status: 'needs_you', lastId: 'newer' })]) {
      const s = server([before])
      expect((await run(s)).outcome).toBe('stale')
      expect(called(s)).toEqual([])
    }
    expect((await run(server([needsYou], { triageAction: async () => ({ refused: ['root'] }) }))).outcome).toBe('stale')
  })

  it('tells "did not happen" from "may have happened"', async () => {
    const failing = (error: Error) => run(server([needsYou], { triageAction: async () => { throw error } }))
    expect(await run(server([down]))).toEqual({ outcome: 'failed', message: "Can't reach Hive. Nothing changed." })
    expect(await failing(new ApiError('auth_rejected', 'Not allowed.'))).toEqual({ outcome: 'failed', message: 'Not allowed.' })
    expect((await failing(down)).outcome).toBe('uncertain')
    expect((await failing(new ApiError('http', 'HTTP 500'))).outcome).toBe('uncertain')
    expect((await run(server([needsYou, down]))).outcome).toBe('uncertain')
    expect((await run(server([needsYou, needsYou]))).outcome).toBe('uncertain')
  })

  it('does not claim what the server does not show', async () => {
    expect((await run(server([needsYou, list({ status: 'snoozed' })]))).message).toMatch(/not settled/)
    expect((await run(server([needsYou, list()]), '1h')).message).toMatch(/not snoozed/)
    expect((await run(server([needsYou, list({ status: 'snoozed' })]), '1h')).message).toMatch(/no wake time/)
    expect((await run(server([needsYou, list({ status: 'in_flight' })]), '1h')).outcome).toBe('uncertain')
  })

  it('does one thing at a time to a thread', async () => {
    const first = run(server([needsYou, list()]))
    expect(await run(server([needsYou, list()]))).toEqual({ outcome: 'failed', message: 'Still working on this one' })
    expect((await first).outcome).toBe('confirmed')
  })
})

describe('reply', () => {
  const members = [{ pubkey: 'Codex1', title: 'Codex_One' }, { pubkey: 'owner', title: 'Owner' }]
  const who = (author: string | null, roster: unknown = members) => replyRecipient(server([], {
    members: async () => roster, thread: async () => ({ events: [{ id: 'other', pubkey: 'x' }, { id: 'last', pubkey: author }] }),
  }), item)

  it('goes to whoever wrote the latest message', async () => {
    expect(await who('codex1')).toEqual({ pubkey: 'Codex1', name: 'CodexOne', title: 'Codex_One' })
    for (const nobody of [who('owner'), who('left-the-project'), who(null)]) expect(await nobody).toBeNull()
    expect(await replyRecipient(server([], { members: async () => { throw down } }), item)).toBeNull()
  })

  const recipient = { pubkey: 'Codex1', name: 'CodexOne', title: 'Codex_One' }
  const send = (more: Record<string, unknown> = {}) => {
    const s = server([], more)
    return { s, outcome: sendReply(s, { draftId: 'd', item, recipient, text: 'ship it' }) }
  }
  const refusing = (kind: string, message = 'No.') => ({ sendMessage: async () => { throw new ApiError(kind, message) } })

  it('is posted as an answer to the message that was read out', async () => {
    const { s, outcome } = send()
    expect(await outcome).toEqual({ result: 'sent', eventId: 'e1' })
    expect((s as { sendMessage: ReturnType<typeof vi.fn> }).sendMessage.mock.calls).toEqual([['c', 'root', '@Codex_One ship it', ['Codex1'], 'last']])
  })

  it('says "not sent" only when that is certain', async () => {
    const kept = { pendingAnswers: async () => ({ last: '@Codex ship it' }) }
    expect(await send(refusing('missing_key', 'Add your key.')).outcome).toEqual({ result: 'failed', reason: 'Add your key.' })
    expect(await send({ ...refusing('refused', 'blocked'), ...kept }).outcome).toEqual({ result: 'failed', reason: 'The relay refused it' })
    expect(await send(refusing('network')).outcome).toEqual({ result: 'failed', reason: "Couldn't reach Hive" })
    expect(await send({ ...refusing('network'), ...kept }).outcome).toEqual({ result: 'uncertain' })
    expect(await send({ ...refusing('unexpected_response'), ...kept }).outcome).toEqual({ result: 'uncertain' })
    expect(await send({ ...refusing('refused', 'Relay request failed (HTTP 502). Your draft is saved.'), ...kept }).outcome).toEqual({ result: 'uncertain' })
    expect(await send({ ...refusing('network'), pendingAnswers: async () => { throw down } }).outcome).toEqual({ result: 'uncertain' })
  })
})

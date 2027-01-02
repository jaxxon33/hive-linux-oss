import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThreadEvent } from '../types'
import type { ReplyWatch } from './reply-watch'

const mocks = vi.hoisted(() => ({
  thread: vi.fn(),
  working: vi.fn(() => false),
  startVoice: vi.fn(),
  voiceBusy: vi.fn(() => false),
}))

vi.mock('../api', () => ({
  api: { thread: mocks.thread },
}))

vi.mock('../store.svelte', () => ({
  hive: { working: mocks.working },
}))

vi.mock('./audio', () => ({
  startVoice: mocks.startVoice,
  voiceBusy: mocks.voiceBusy,
}))

import { replies } from './replies.svelte'

const CHANNEL = '11111111-1111-4111-8111-111111111111'
const ROOT = '1'.repeat(64)
const AGENT_PK = 'a'.repeat(64)
const OWNER_PK = 'b'.repeat(64)

function makeTurn(speakResult: boolean | Promise<boolean> = true) {
  return {
    speak: vi.fn(async (_text: string) => speakResult),
    end: vi.fn(),
  }
}

function makeWatch(overrides: Partial<ReplyWatch> = {}): ReplyWatch {
  return {
    channelId: CHANNEL,
    rootId: ROOT,
    sentEventId: '2'.repeat(64),
    sentAt: Date.parse('2026-12-01T12:00:00Z'),
    agents: [{ pubkey: AGENT_PK, name: 'Nova' }],
    voiceThread: true,
    ...overrides,
  }
}

let docHidden = false

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(Date.parse('2026-12-01T12:00:10Z'))
  docHidden = false
  vi.stubGlobal('document', {
    get hidden() {
      return docHidden
    },
  })
  mocks.thread.mockReset()
  mocks.working.mockReset().mockReturnValue(false)
  mocks.startVoice.mockReset()
  mocks.voiceBusy.mockReset().mockReturnValue(false)
  replies.stop()
  replies.mute = false
})

afterEach(() => {
  replies.stop()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('voice replies.svelte store', () => {
  it('watches a thread, skips polls while hidden, auto-plays answer, and reads More', async () => {
    const turn = makeTurn(true)
    mocks.startVoice.mockReturnValue(turn)
    const longAnswer =
      'First sentence answers the question clearly with enough context to fill the opening summary. '.repeat(4) + '\n\nSecond paragraph has extra detail that only More should read aloud.'

    replies.begin(makeWatch())
    expect(replies.state).toEqual({ is: 'waiting', names: 'Nova' })
    expect(replies.fromWatch).toBe(true)

    // Hidden document skips polling.
    docHidden = true
    await vi.advanceTimersByTimeAsync(4000)
    expect(mocks.thread).not.toHaveBeenCalled()

    // Visible poll sees agent still working -> progress state.
    docHidden = false
    mocks.working.mockReturnValue(true)
    mocks.thread.mockResolvedValueOnce({
      events: [
        {
          id: '3'.repeat(64),
          pubkey: AGENT_PK,
          label: 'Nova',
          createdAt: '2026-12-01T12:00:05Z',
          content: 'Looking at the logs now.',
          mentionsOwner: false,
        },
      ],
      total: 1,
      truncated: false,
    })
    await vi.advanceTimersByTimeAsync(4000)
    expect(replies.state.is).toBe('progress')

    // Next poll delivers final answer -> auto-plays and transitions to spoke with rest.
    mocks.working.mockReturnValue(false)
    mocks.thread.mockResolvedValueOnce({
      events: [
        {
          id: '4'.repeat(64),
          pubkey: AGENT_PK,
          label: 'Nova',
          createdAt: '2026-12-01T12:00:09Z',
          content: `${longAnswer}\n\nStatus: done`,
          mentionsOwner: true,
        },
      ],
      total: 2,
      truncated: false,
    })
    await vi.advanceTimersByTimeAsync(4000)
    expect(turn.speak).toHaveBeenCalledTimes(1)
    expect(turn.speak.mock.calls[0][0]).toContain('Nova says:')
    expect(turn.end).toHaveBeenCalledTimes(1)
    expect(replies.state.is).toBe('spoke')
    if (replies.state.is === 'spoke') {
      expect(replies.state.rest).toContain('Second paragraph')
    }

    // Calling more() speaks the remaining text and clears rest.
    replies.more()
    await vi.advanceTimersByTimeAsync(0)
    expect(turn.speak).toHaveBeenCalledTimes(2)
    expect(turn.speak.mock.calls[1][0]).toContain('Second paragraph')
    if (replies.state.is === 'spoke') {
      expect(replies.state.rest).toBe('')
    }
  })

  it('queues behind Play when voice is busy, supports manual read/stopSpeaking, and tracks mute', async () => {
    mocks.voiceBusy.mockReturnValue(true)
    mocks.thread.mockResolvedValueOnce({
      events: [
        {
          id: '5'.repeat(64),
          pubkey: AGENT_PK,
          label: 'Nova',
          createdAt: '2026-12-01T12:00:08Z',
          content: 'Ready for review.\n\nStatus: review',
          mentionsOwner: true,
        },
      ],
      total: 1,
      truncated: false,
    })

    replies.begin(makeWatch())
    await vi.advanceTimersByTimeAsync(4000)
    expect(replies.state.is).toBe('ready')
    expect(mocks.startVoice).not.toHaveBeenCalled()

    // Manual play() starts speaking; if turn.speak resolves false, mute is flagged.
    let finishSpeak!: (ok: boolean) => void
    const slowTurn = {
      speak: vi.fn((_text: string) => new Promise<boolean>((r) => (finishSpeak = r))),
      end: vi.fn(),
    }
    mocks.startVoice.mockReturnValueOnce(slowTurn)
    replies.play()
    expect(replies.state.is).toBe('speaking')
    finishSpeak(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(replies.mute).toBe(true)
    expect(replies.state.is).toBe('spoke')

    // Manual read() on a message sets fromWatch=false and can be interrupted via stopSpeaking().
    const hangingTurn = {
      speak: vi.fn((_text: string) => new Promise<boolean>(() => {})),
      end: vi.fn(),
    }
    mocks.startVoice.mockReturnValueOnce(hangingTurn)
    const ev: ThreadEvent = {
      id: '6'.repeat(64),
      pubkey: OWNER_PK,
      label: 'Alice',
      createdAt: '2026-12-01T12:00:01Z',
      content: 'Read this message.',
      mentionsOwner: false,
    }
    replies.read(ev)
    expect(replies.fromWatch).toBe(false)
    expect(replies.state.is).toBe('speaking')
    replies.stopSpeaking()
    expect(hangingTurn.end).toHaveBeenCalledTimes(1)
    expect(replies.state.is).toBe('spoke')

    // If audio cannot be acquired (startVoice returns null), state settles directly to spoke.
    mocks.startVoice.mockReturnValueOnce(null)
    replies.read(ev)
    expect(replies.state.is).toBe('spoke')
  })

  it('stops watching when the watch finishes past the timeout', async () => {
    mocks.thread.mockResolvedValue({ events: [], total: 0, truncated: false })
    replies.begin(makeWatch({ sentAt: Date.parse('2026-12-01T11:00:00Z') }))
    await vi.advanceTimersByTimeAsync(4000)
    expect(replies.state).toEqual({ is: 'idle' })
    expect(replies.watch).toBeNull()
  })
})

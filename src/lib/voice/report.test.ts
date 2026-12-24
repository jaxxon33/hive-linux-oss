// Ported from the iPhone app's VoiceReportTests.swift, so both read alike.
import { describe, expect, it } from 'vitest'
import type { TriageThread } from '../types'
import { clean, decision, duration, hasStatusLine, headline, overview, split, spoken, summary, voiceItem, voiceItems, waiting } from './report'

const now = Date.parse('2027-01-15T08:00:00Z')
const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString()
const thread = (rootId: string, more: Partial<TriageThread> = {}): TriageThread => ({
  rootId, channelId: `c-${rootId}`, channelName: 'ui-design', channelType: 'channel', rootAt: ago(7300), rootSnippet: `Root ${rootId}`,
  lastId: `e-${rootId}`, lastAt: ago(7200), lastLabel: 'Codex', lastSnippet: 'Should I ship it?', status: 'needs_you', count: 1,
  reportKind: 'question', ...more,
})
const item = (more: Partial<TriageThread> = {}) => voiceItem(thread('a', more), now)
const waitingSince = (seconds: number, overdue = false) => ({ since: ago(seconds), due: ago(0), overdue, source: 'follow_up' }) as TriageThread['waiting']

describe('items', () => {
  it('lists what needs the owner in Next order', () => {
    const threads = [thread('done', { reportKind: 'done' }), thread('plain', { reportKind: undefined }), thread('ask'),
      thread('snoozed', { status: 'snoozed' }), thread('review', { reportKind: 'review' }), thread('flight', { status: 'in_flight' })]
    expect(voiceItems(threads, now).map((i) => i.rootId)).toEqual(['ask', 'review', 'plain', 'done'])
  })

  it('says who, where and what', () => {
    expect(headline(item())).toBe('Codex in ui design asks you a question')
    expect(headline(item({ reportKind: 'review' }))).toBe('Codex in ui design wants your review')
    expect(headline(item({ reportKind: 'done' }))).toBe('Codex in ui design reports it is done')
    expect(headline(item({ reportKind: undefined }))).toBe('Codex in ui design posted an update')
    expect(headline(item({ channelType: 'dm', channelName: 'owner' }))).toBe('Codex in a direct message asks you a question')
    expect(item({ lastLabel: '' }).who).toBe('Someone')
  })

  it('takes urgency from kind and waiting', () => {
    expect(item().urgency).toBe('ask')
    expect(item({ reportKind: 'done' }).urgency).toBe('done')
    expect(item({ reportKind: undefined }).urgency).toBe('update')
    expect(item({ reportKind: 'done', waiting: waitingSince(100_000, true) }).urgency).toBe('overdue')
  })

  it('falls back to the title when the message has no words', () => {
    expect(item({ lastSnippet: '   ', title: 'Release plan' }).ask).toBe('Release plan')
  })
})

describe('waiting time', () => {
  it('is said plainly', () => {
    const said = [20, 60, 300, 3600, 7320, 47 * 3600, 72 * 3600, -500].map((s) => duration(ago(s), now))
    expect(said).toEqual(['less than a minute', '1 minute', '5 minutes', '1 hour', '2 hours', '47 hours', '3 days', 'less than a minute'])
    expect(duration('not a date', now)).toBe('a while')
  })

  it('counts from when it started waiting on the owner', () => {
    expect(waiting(item({ lastAt: ago(600), waiting: waitingSince(3 * 3600) }))).toBe('Waiting 3 hours.')
    expect(waiting(item({ lastAt: ago(600) }))).toBe('Waiting 10 minutes.')
    expect(waiting(item({ waiting: waitingSince(7200, true) }))).toBe('Overdue. Waiting 2 hours.')
    expect(waiting(item({ reportKind: 'done', lastAt: ago(1800) }))).toBe('Posted 30 minutes ago.')
  })
})

describe('the decision', () => {
  it('is the last question, or the first sentence', () => {
    expect(decision('I checked the build. Everything passes except one flaky test. Should I retry it or skip it?')).toBe('Should I retry it or skip it?')
    expect(decision('Done: migrated the schema. Tests are green. Notes below.')).toBe('Done: migrated the schema.')
  })

  it('gives a very short question its context', () => {
    expect(decision('Deploy is ready to go out tonight. OK?')).toBe('Deploy is ready to go out tonight. OK?')
  })

  it('is cut at a word when long', () => {
    const short = decision('alpha beta '.repeat(40) + '?')
    expect(short.length).toBeLessThanOrEqual(161)
    expect(short).toMatch(/\w…$/)
  })
})

describe('text', () => {
  it('leaves markdown, links, code and ids unread', () => {
    const cleaned = clean('## Result\n- **Merged** [PR 12](https://github.com/x/y/pull/12) at https://example.com/a/b\n```\nlet x = 1\n```\nEvent 0123456789abcdef0123 `ok`.')
    expect(cleaned).toBe('Result Merged PR 12 at a link Event ok.')
  })

  it('keeps version numbers whole', () => {
    expect(split('Bumped to v1.2 today. Ship it?')).toEqual(['Bumped to v1.2 today.', 'Ship it?'])
  })

  it('reads the opening, then the rest', () => {
    expect(spoken('**Yes.** It works. See [the PR](https://x.y/1). Fourth sentence here. Fifth.\n\n```\ncode\n```\nStatus: done'))
      .toEqual({ opening: 'Yes. It works. See the PR.', rest: 'Fourth sentence here. Fifth.' })
    const long = 'word '.repeat(70).trim() + '.'
    expect(spoken(`${long} ${long}`)).toEqual({ opening: long, rest: long })
    expect(spoken('Status: done')).toEqual({ opening: '', rest: '' })
  })

  it('knows a Status line from a sentence', () => {
    expect(hasStatusLine('x\nStatus: review')).toBe(true)
    expect(hasStatusLine('x\n**Status:** done')).toBe(true)
    expect(hasStatusLine('The status: done is not a footer')).toBe(false)
  })
})

describe('the report', () => {
  it('counts by kind', () => {
    const items = voiceItems([thread('a'), thread('b'), thread('c', { reportKind: 'done' }), thread('d', { reportKind: 'review' })], now)
    expect(overview(items)).toBe('4 things need you: 2 questions, 1 review and 1 done report.')
    expect(overview([items[0]])).toBe('1 thing needs you: 1 question.')
    expect(overview([])).toBe('Nothing needs you right now.')
  })

  it('says who, what, the decision and the wait', () => {
    const one = item({ lastSnippet: 'Checked it. Should I merge to main?', waiting: waitingSince(7200) })
    const said = 'Codex in ui design asks you a question. Should I merge to main? Waiting 2 hours.'
    expect(summary(one, 1, 1)).toBe(said)
    expect(summary(one, 2, 3)).toBe(`Number 2 of 3. ${said}`)
  })
})

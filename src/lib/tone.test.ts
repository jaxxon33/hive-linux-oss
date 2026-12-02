import { describe, expect, it } from 'vitest'
import { theme } from './theme.svelte'
import { channelTone, threadTone, toneFill, toneInk, toneLabel } from './tone'
describe('attention palette', () => {
  it('preserves the three muted shades and uses matching blue and quiet grey', () => {
    expect(toneFill('fresh')).toBe('#f38ba8')
    expect(toneFill('done')).toBe('#a6e3a1')
    expect(toneFill('inFlight')).toBe('#89b4fa')
    expect(toneFill('quiet')).toBe('#313244')
    expect(toneInk('quiet')).toBe('#b4bcdc')
    expect(toneInk('done')).toBe('#1e1e2e')
    expect(toneLabel('done')).toBe('Ready to settle')
  })
  it('switches to the light palette and back', () => {
    theme.appearance = 'light'
    expect(toneFill('fresh')).toBe('#e85c7c')
    expect(toneFill('quiet')).toBe('#d0d4e0')
    expect(toneInk('quiet')).toBe('#444860')
    theme.appearance = 'dark'
    expect(toneFill('fresh')).toBe('#f38ba8')
  })
  it('keeps done ready until settled, with due follow-ups taking priority', () => {
    expect(threadTone('needs_you', false, 'done')).toBe('done')
    expect(threadTone('needs_you', true, 'done', true)).toBe('fresh')
    expect(threadTone('needs_you', false, 'question')).toBe('fresh')
    expect(threadTone('snoozed', true, 'question')).toBe('quiet')
    expect(threadTone('settled', true, 'done')).toBe('quiet')
    expect(threadTone('in_flight', false)).toBe('inFlight')
  })
  it('old untagged needs-you threads need attention (no Look soon)', () => {
    expect(threadTone('needs_you', false)).toBe('fresh')
    expect(toneLabel('fresh')).toBe('Needs attention')
  })
  it('prioritizes unanswered decisions over completed project reports', () => {
    expect(channelTone('needs_you', 2, ['done', 'fresh'])).toBe('fresh')
    expect(channelTone('needs_you', 0, ['done', 'fresh'])).toBe('fresh')
    expect(channelTone('needs_you', 1, ['done'])).toBe('done')
    expect(channelTone('needs_you', 0)).toBe('fresh')
    expect(channelTone('snoozed', 0)).toBe('quiet')
  })
})

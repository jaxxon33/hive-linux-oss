import { describe, expect, it } from 'vitest'
import { jobTime, resultLabels } from './jobs'
import { headline, providerTitle } from './usage'
import type { UsageMetric, UsageProvider } from './types'

function makeProvider(id: string, label: string, metrics: UsageMetric[] = []): UsageProvider {
  return { id, label, status: 'ok', scope: 's', note: 'n', metrics }
}

describe('jobs formatting and labels', () => {
  it('formats valid ISO job timestamps and falls back to Unavailable for null/invalid values', () => {
    expect(jobTime(null)).toBe('Unavailable')
    expect(jobTime('')).toBe('Unavailable')
    expect(jobTime('not-a-date')).toBe('Unavailable')
    const formatted = jobTime('2026-12-01T12:30:00Z')
    expect(formatted).not.toBe('Unavailable')
    expect(formatted.length).toBeGreaterThan(4)
  })

  it('exposes human-readable labels for every scheduled job result', () => {
    expect(resultLabels).toEqual({
      ok: 'OK',
      failed: 'Failed',
      running: 'Running',
      never: 'Not run yet',
      unknown: 'Unknown',
    })
  })
})

describe('usage provider titles and Grok Bot headline selection', () => {
  it('maps built-in provider ids and falls back to custom label or id', () => {
    expect(providerTitle(makeProvider('claude-code', 'raw'))).toBe('Claude')
    expect(providerTitle(makeProvider('codex', 'raw'))).toBe('Codex')
    expect(providerTitle(makeProvider('cursor', 'raw'))).toBe('Cursor')
    expect(providerTitle(makeProvider('cursor-grok-bot', 'raw'))).toBe('Grok Bot')
    expect(providerTitle(makeProvider('custom', 'Custom Pool'))).toBe('Custom Pool')
    expect(providerTitle(makeProvider('custom-id', ''))).toBe('custom-id')
  })

  it('follows Grok Bot headline priority order', () => {
    const events: UsageMetric = { label: 'Events', value: 200, unit: 'count' }
    const cost: UsageMetric = { label: 'Model-cost equivalent', value: 18, unit: 'usd' }
    const weekly: UsageMetric = { label: 'Weekly', value: 25, unit: 'percent' }

    expect(headline(makeProvider('cursor-grok-bot', 'Grok', [events, cost]))?.label).toBe('Model-cost equivalent')
    expect(headline(makeProvider('cursor-grok-bot', 'Grok', [events, cost, weekly]))?.label).toBe('Weekly')
    expect(headline(makeProvider('cursor-grok-bot', 'Grok', [events]))?.label).toBe('Events')
  })
})

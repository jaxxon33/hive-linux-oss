import { describe, expect, it } from 'vitest'
import { exhausted, formatMetric, secondaryAlerts, shortLabel, gpuLevel, gpuUsage, gx10Fresh, gx10Known, headerProviders, headline, usageEnabled, level, pace, percentText, resetCountdown } from './usage'
import type { UsageMetric, UsagePayload, UsageProvider } from './types'

const NOW = Date.parse('2026-10-04T12:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()
const provider = (id: string, metrics: UsageMetric[] = [], status = 'ok'): UsageProvider => ({
  id,
  label: id,
  status,
  scope: 's',
  note: 'n',
  metrics,
})

describe('header providers', () => {
  it('puts the familiar providers first, then the rest', () => {
    const usage: UsagePayload = {
      refreshedAt: iso(NOW),
      cacheSeconds: 300,
      providers: [provider('cursor-grok-bot'), provider('other'), provider('codex'), provider('claude-code'), provider('cursor', [], 'error')],
    }
    expect(headerProviders(usage).map((p) => p.id)).toEqual(['claude-code', 'codex', 'cursor-grok-bot', 'other'])
    expect(headerProviders(null)).toEqual([])
  })
  it('shows any working provider from a custom feed, in feed order after the familiar ones', () => {
    const usage: UsagePayload = { refreshedAt: iso(NOW), cacheSeconds: 300, providers: [provider('zeta'), provider('codex'), provider('alpha'), provider('beta', [], 'error')] }
    expect(headerProviders(usage).map((p) => p.id)).toEqual(['codex', 'zeta', 'alpha'])
  })
  it('enables quotas only when the server advertises a feed', () => {
    expect(usageEnabled({ usageConfigured: true })).toBe(true)
    expect(usageEnabled({ usageConfigured: false })).toBe(false)
    expect(usageEnabled({})).toBe(false)
    expect(usageEnabled(null)).toBe(false)
  })
  it('picks the preferred headline metric, else the first', () => {
    const m = (label: string): UsageMetric => ({ label, value: 1, unit: 'percent' })
    expect(headline(provider('claude-code', [m('5h window'), m('1wk window')]))?.label).toBe('1wk window')
    expect(headline(provider('cursor', [m('Other Models'), m('Cursor Models')]))?.label).toBe('Cursor Models')
    expect(headline(provider('codex', [m('weird')]))?.label).toBe('weird')
  })
  it('headlines the longest metered window (2026-10-07)', () => {
    const w = (label: string, value: number, windowSeconds: number): UsageMetric => ({ label, value, unit: 'percent', windowSeconds })
    expect(headline(provider('claude-code', [w('5h window', 16, 18000), w('Weekly', 61, 604800), w('Weekly · Opus', 70, 604800)]))?.label).toBe('Weekly')
    expect(headline(provider('codex', [w('5h window', 39, 18000), w('1wk window', 19, 604800)]))?.label).toBe('1wk window')
    expect(headline(provider('cursor', [w('Other Models', 100, 2592000), w('Cursor Models', 61, 2592000)]))?.label).toBe('Cursor Models')
  })
  it('raises other meters at 80%+ as badges, highest first', () => {
    const w = (label: string, value: number, resetsAt?: string): UsageMetric => ({ label, value, unit: 'percent', resetsAt })
    const p = provider('claude-code', [w('5h window', 85), w('Weekly', 90), w('Weekly · Opus', 100), w('Weekly · Sonnet', 40), w('Old', 95, iso(NOW - 1000))])
    expect(secondaryAlerts(p, p.metrics[1], NOW).map((m) => m.label)).toEqual(['Weekly · Opus', '5h window'])
    expect(shortLabel('5h window')).toBe('5h')
    expect(shortLabel('Weekly · Opus')).toBe('Opus')
    expect(shortLabel('Other Models')).toBe('Other')
  })
  it('exhausted weekly buckets are never hidden', () => {
    expect(exhausted(provider('claude-code', [{ label: '5h window', value: 20, unit: 'percent' }, { label: '1wk window', value: 100, unit: 'percent' }]))).toBe(true)
    expect(exhausted(provider('claude-code', [{ label: '5h window', value: 99, unit: 'percent' }]))).toBe(false)
  })
})

describe('formatting', () => {
  it('formats percent, usd and other units', () => {
    expect(formatMetric({ label: 'a', value: 41.6, unit: 'percent' })).toBe('42% used')
    expect(formatMetric({ label: 'a', value: 250, unit: 'percent' })).toBe('100% used')
    expect(formatMetric({ label: 'a', value: 12.5, unit: 'usd' })).toBe('$12.50 used')
    expect(formatMetric({ label: 'a', value: 1200, unit: 'events' })).toBe('1,200 events used')
  })
  it('stops warning at reset but keeps independent exhausted windows visible', () => {
    const weekly: UsageMetric = { label: 'Weekly', value: 100, unit: 'percent', resetsAt: iso(NOW) }
    const p = provider('codex', [weekly])
    expect(exhausted(p, NOW - 1)).toBe(true)
    expect(resetCountdown(weekly, NOW - 1)).toBe('<1m')
    expect(exhausted(p, NOW)).toBe(false)
    expect(resetCountdown(weekly, NOW)).toBe('Reset due')
    expect(exhausted(provider('codex', [weekly, { ...weekly, resetsAt: iso(NOW + 1) }]), NOW)).toBe(true)
  })

  it('counts down to reset', () => {
    const m = (ms: number): UsageMetric => ({ label: 'a', value: 1, unit: 'percent', resetsAt: iso(NOW + ms) })
    expect(resetCountdown(m(90 * 60_000), NOW)).toBe('1h 30m')
    expect(resetCountdown(m(58 * 60_000), NOW)).toBe('58m')
    expect(resetCountdown(m(60 * 60_000), NOW)).toBe('1h 0m')
    expect(resetCountdown(m(26 * 3600_000), NOW)).toBe('1d 2h')
    expect(resetCountdown(m(-5000), NOW)).toBe('Reset due')
    expect(resetCountdown({ label: 'a', value: 1, unit: 'percent' }, NOW)).toBeNull()
  })
  it('shows dashes for missing GX10 numbers', () => {
    expect(percentText(null)).toBe('—')
    expect(percentText(Number.NaN)).toBe('—')
    expect(percentText(47.6)).toBe('48%')
    expect(percentText(140)).toBe('100%')
  })
})

describe('pacing', () => {
  const window5h = 5 * 3600
  const metric = (used: number, elapsedFraction: number): UsageMetric => ({
    label: '5h window',
    value: used,
    unit: 'percent',
    windowSeconds: window5h,
    resetsAt: iso(NOW + (1 - elapsedFraction) * window5h * 1000),
  })
  it('on track / under / over / critical', () => {
    expect(pace(metric(50, 0.5), NOW)?.level).toBe('onTrack')
    expect(pace(metric(20, 0.5), NOW)?.level).toBe('under')
    expect(pace(metric(62, 0.5), NOW)?.level).toBe('over')
    expect(pace(metric(80, 0.5), NOW)?.level).toBe('critical')
  })
  it('an early spike is "over", not "critical", until the window is 10% elapsed', () => {
    const p = pace(metric(30, 0.05), NOW)!
    expect(p.reliable).toBe(false)
    expect(p.level).toBe('over')
  })
  it('uses an explicit start time when given', () => {
    const m: UsageMetric = { label: 'w', value: 50, unit: 'percent', windowSeconds: 1, startsAt: iso(NOW - 3600_000), resetsAt: iso(NOW + 3600_000) }
    expect(pace(m, NOW)?.elapsed).toBeCloseTo(50)
  })
  it('has no pace without a window or for non-percent metrics, and falls back to >=90% = critical', () => {
    expect(pace({ label: 'a', value: 5, unit: 'usd', windowSeconds: 10, resetsAt: iso(NOW + 5000) }, NOW)).toBeNull()
    expect(level({ label: 'a', value: 95, unit: 'percent' }, NOW)).toBe('critical')
    expect(level({ label: 'a', value: 50, unit: 'percent' }, NOW)).toBe('none')
  })
})

describe('GX10 freshness', () => {
  const base = { ok: true, stale: false, cpuPercent: 10, gpuPercent: 20 }
  it('is fresh only when ok, not stale, error-free and under 15 s old', () => {
    expect(gx10Fresh({ ...base, collectedAt: iso(NOW - 10_000) }, NOW)).toBe(true)
    expect(gx10Fresh({ ...base, collectedAt: iso(NOW - 16_000) }, NOW)).toBe(false)
    expect(gx10Fresh({ ...base, collectedAt: iso(NOW), stale: true }, NOW)).toBe(false)
    expect(gx10Fresh({ ...base, collectedAt: iso(NOW), error: 'x' }, NOW)).toBe(false)
    expect(gx10Fresh({ ...base, ok: false, collectedAt: iso(NOW) }, NOW)).toBe(false)
    expect(gx10Fresh({ ...base, collectedAt: null }, NOW)).toBe(false)
    expect(gx10Fresh(null, NOW)).toBe(false)
  })
})

describe('GPU bar (hive-apple #14)', () => {
  const fresh = (gpu: number | null) => ({
    ok: true, stale: false, error: null, cpuPercent: 10, gpuPercent: gpu,
    collectedAt: new Date(NOW - 5_000).toISOString(),
  }) as unknown as Parameters<typeof gpuUsage>[0]
  it('clamps fresh readings and hides stale or missing ones', () => {
    expect(gpuUsage(fresh(42.4), NOW)).toBe(42.4)
    expect(gpuUsage(fresh(140), NOW)).toBe(100)
    expect(gpuUsage(fresh(null), NOW)).toBeNull()
    expect(gpuUsage({ ...fresh(50)!, collectedAt: new Date(NOW - 60_000).toISOString() } as never, NOW)).toBeNull()
    expect(gpuUsage(null, NOW)).toBeNull()
  })
  it('colours the bar green, yellow from 65%, red from 90%', () => {
    expect([gpuLevel(10), gpuLevel(65), gpuLevel(90), gpuLevel(null)]).toEqual(['quiet', 'inFlight', 'fresh', null])
  })
})

describe('gx10Known', () => {
  function memory() {
    const items = new Map<string, string>()
    return { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) }
  }
  const sample = { ok: true, cpuPercent: 1, gpuPercent: 2, collectedAt: '2026-11-24T00:00:00Z', stale: false, error: null }
  const notConfigured = { ok: false, cpuPercent: null, gpuPercent: null, collectedAt: null, stale: true, error: 'ui activity unavailable: HIVE_UI_BASE_URL is not set' }

  it('hides the row on a server that has never sent a sample', () => {
    const s = memory()
    expect(gx10Known(s, 'https://new.example', notConfigured)).toBe(false)
    expect(gx10Known(s, 'https://new.example', null)).toBe(false)
    expect(gx10Known(s, null, sample)).toBe(false)
  })

  it('keeps the row, per server, once a sample has arrived', () => {
    const s = memory()
    expect(gx10Known(s, 'https://home.example', sample)).toBe(true)
    expect(gx10Known(s, 'https://home.example', null)).toBe(true)
    expect(gx10Known(s, 'https://other.example', null)).toBe(false)
  })
})

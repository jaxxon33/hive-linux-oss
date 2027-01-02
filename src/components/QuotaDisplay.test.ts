import { render } from 'svelte/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hive } from '../lib/store.svelte'
import type { UsageMetric, UsageProvider } from '../lib/types'
import { PALETTE } from '../lib/tone'
import QuotaChips from './QuotaChips.svelte'
import QuotaModal from './QuotaModal.svelte'
import Telemetry from './Telemetry.svelte'

const NOW = Date.parse('2026-12-01T12:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()

function makeProvider(id: string, metrics: UsageMetric[], overrides: Partial<UsageProvider> = {}): UsageProvider {
  return {
    id,
    label: id,
    status: 'ok',
    scope: 'shared pool',
    note: 'Updated from feed',
    metrics,
    ...overrides,
  }
}

beforeEach(() => {
  hive.now = NOW
  hive.usage = null
  hive.gx10 = null
  hive.hasGx10 = false
  hive.modal = null
  hive.modalBusy = false
})

afterEach(() => {
  hive.usage = null
  hive.gx10 = null
  hive.hasGx10 = false
})

describe('QuotaChips.svelte', () => {
  it('renders an unavailable notice when no usage payload is loaded', () => {
    const html = render(QuotaChips).body
    expect(html).toContain('Quotas unavailable')
    expect(html).not.toContain('data-testid="quota-')
  })

  it('orders working providers, renders meters/pace/resets/alerts, and handles non-percent metrics', () => {
    const window5h = 5 * 3600
    hive.usage = {
      refreshedAt: iso(NOW),
      cacheSeconds: 60,
      providers: [
        makeProvider('cursor-grok-bot', [{ label: 'Model-cost equivalent', value: 12.5, unit: 'usd' }]),
        makeProvider('custom-pool', [], { label: 'Custom Pool' }),
        makeProvider('codex', [
          { label: '1wk window', value: 92, unit: 'percent', windowSeconds: 7 * 86400, resetsAt: iso(NOW + 26 * 3600_000) },
          { label: '5h window', value: 85, unit: 'percent', resetsAt: iso(NOW + 3600_000) },
        ]),
        makeProvider('claude-code', [
          { label: 'Weekly', value: 95, unit: 'percent', windowSeconds: 7 * 86400, resetsAt: iso(NOW - 1000) },
          { label: 'Weekly · Opus', value: 96, unit: 'percent', resetsAt: iso(NOW + 3600_000) },
        ]),
        makeProvider('cursor', [{ label: 'Cursor Models', value: 40, unit: 'percent', windowSeconds: window5h, resetsAt: iso(NOW + 2 * 3600_000) }], {
          status: 'error',
        }),
      ],
    }

    const html = render(QuotaChips).body
    // Familiar providers appear first in canonical order; errored provider is hidden.
    const claudeIdx = html.indexOf('data-testid="quota-claude-code"')
    const codexIdx = html.indexOf('data-testid="quota-codex"')
    const grokIdx = html.indexOf('data-testid="quota-cursor-grok-bot"')
    const customIdx = html.indexOf('data-testid="quota-custom-pool"')
    expect(claudeIdx).toBeGreaterThan(-1)
    expect(codexIdx).toBeGreaterThan(claudeIdx)
    expect(grokIdx).toBeGreaterThan(codexIdx)
    expect(customIdx).toBeGreaterThan(grokIdx)
    expect(html).not.toContain('data-testid="quota-cursor"')

    // Meters, pace ticks, reset countdowns, and secondary alert colors.
    expect(html).toContain('role="meter"')
    expect(html).toContain('aria-label="Codex 1wk window"')
    expect(html).toContain('aria-valuenow="92"')
    expect(html).toContain('resets 1d 2h')
    expect(html).toContain('reset due')
    expect(html).toContain('meter-pace')
    expect(html).toContain(`color:${PALETTE.yellow}`)
    expect(html).toContain('5h 85%')
    expect(html).toContain(`color:${PALETTE.red}`)
    expect(html).toContain('Opus 96%')

    // Non-percent and empty metrics show formatted text or Unavailable.
    expect(html).toContain('Grok Bot')
    expect(html).toContain('$12.50 used')
    expect(html).toContain('Custom Pool')
    expect(html).toContain('Unavailable')
  })
})

describe('QuotaModal.svelte', () => {
  it('renders provider details, exhausted alert, progress bars, pace projections, and timestamps', () => {
    hive.usage = {
      refreshedAt: iso(NOW),
      cacheSeconds: 60,
      providers: [
        makeProvider('claude-code', [
          {
            label: 'Weekly',
            value: 60,
            unit: 'percent',
            windowSeconds: 7 * 86400,
            resetsAt: iso(NOW + 3.5 * 86400_000),
          },
          {
            label: '5h window',
            value: 100,
            unit: 'percent',
            windowSeconds: 5 * 3600,
            resetsAt: iso(NOW + 3600_000),
          },
          {
            label: 'Spend',
            value: 15,
            unit: 'usd',
          },
        ], { scope: 'Org subscription', note: 'Shared across Claude agents' }),
      ],
    }

    const html = render(QuotaModal, { props: { providerId: 'claude-code' } }).body
    expect(html).toContain('role="dialog"')
    expect(html).toContain('aria-label="Claude"')
    expect(html).toContain('Org subscription')
    expect(html).toContain('role="alert">Quota exhausted</div>')
    expect(html).toContain('role="progressbar"')
    expect(html).toContain('aria-label="Weekly"')
    expect(html).toContain('40% remaining · Ahead of pace')
    expect(html).toContain('50% elapsed · 120% projected at reset')
    expect(html).toContain('0% remaining · Likely to exhaust early')
    expect(html).toContain('Spend · $15.00 used')
    expect(html).toContain('Shared across Claude agents')
    expect(html).toContain('Updated ')
  })

  it('renders fallback text when the requested provider is missing', () => {
    const html = render(QuotaModal, { props: { providerId: 'missing' } }).body
    expect(html).toContain('aria-label="Quota"')
    expect(html).toContain('Quota details are unavailable.')
  })
})

describe('Telemetry.svelte', () => {
  it('renders legend and hides GPU meter until the server has reported GX10 data', () => {
    const html = render(Telemetry).body
    expect(html).toContain('Needs attention')
    expect(html).toContain('Waiting')
    expect(html).not.toContain('data-testid="gx10"')
  })

  it('renders Unavailable when GX10 is known but stale, and renders live GPU usage meter when fresh', () => {
    hive.hasGx10 = true
    hive.gx10 = { ok: true, stale: true, error: null, collectedAt: iso(NOW - 30_000), gpuPercent: 50 }
    const staleHtml = render(Telemetry).body
    expect(staleHtml).toContain('data-testid="gx10"')
    expect(staleHtml).toContain('aria-valuetext="Unavailable"')
    expect(staleHtml).toContain('Unavailable')

    hive.gx10 = { ok: true, stale: false, error: null, collectedAt: iso(NOW - 2_000), gpuPercent: 92.4 }
    const hotHtml = render(Telemetry).body
    expect(hotHtml).toContain('aria-valuenow="92.4"')
    expect(hotHtml).toContain('aria-valuetext="92%"')
    expect(hotHtml).toContain('width:92.4%')
  })
})

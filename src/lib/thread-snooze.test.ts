import { compile } from 'svelte/compiler'
import { describe, expect, it } from 'vitest'
import threadSrc from '../components/Thread.svelte?raw'

describe('Thread Snooze menu parity', () => {
  it('compiles Thread.svelte cleanly with zero Svelte warnings', () => {
    const compiled = compile(threadSrc, { filename: 'Thread.svelte', generate: 'client' })
    expect(compiled.warnings).toEqual([])
  })

  it('renders a full-screen dismiss backdrop under the menu when Snooze is open', () => {
    expect(threadSrc).toContain('class="snooze-dismiss"')
    expect(threadSrc).toContain('data-testid="snooze-dismiss"')
    expect(threadSrc).toContain('onclick={dismissSnooze}')
    expect(threadSrc).toMatch(/\.snooze-dismiss\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0;[^}]*z-index:\s*4;/s)
  })

  it('offers Cancel alongside Snooze inside Set time…', () => {
    expect(threadSrc).toContain('data-testid="snooze-time-picker"')
    expect(threadSrc).toContain('data-testid="snooze-time-cancel">Cancel</button>')
    expect(threadSrc).toContain('data-testid="snooze-time-confirm">Snooze</button>')
  })

  it('uses snoozeUntilIso so valid under-60s picks stay enabled and clamp at submit', () => {
    expect(threadSrc).toContain('disabled={busy || !snoozeUntilIso(snoozeAt)}')
    expect(threadSrc).toContain('const until = snoozeUntilIso(snoozeAt)')
  })
})

import { describe, expect, it } from 'vitest'
import { bandWidth, flowText, fitStatus } from './hextext'

// Monospace stand-in: every character is 6px wide.
const measure = (s: string) => s.length * 6
const W = 190
const H = 190 * (Math.sqrt(3) / 2)

describe('bandWidth', () => {
  it('is widest at the middle and narrows toward the top and bottom', () => {
    const mid = bandWidth(W, H, H / 2 - 5, H / 2 + 5, 10)
    const top = bandWidth(W, H, 10, 25, 10)
    const low = bandWidth(W, H, H - 40, H - 25, 10)
    expect(mid).toBeGreaterThan(top)
    expect(mid).toBeGreaterThan(low)
    expect(top).toBeGreaterThan(0)
  })
})

describe('flowText', () => {
  const title = 'starlink mini on the roof needs a new mount and a longer cable before the storm arrives tomorrow afternoon'
  it('fits every line inside its own band and widens toward the middle', () => {
    const layout = flowText(title, W, H, measure)
    expect(layout.lines.length).toBeGreaterThan(2)
    for (const line of layout.lines) expect(measure(line.text)).toBeLessThanOrEqual(line.width + 1e-9)
    const widths = layout.lines.map((l) => l.width)
    const peak = widths.indexOf(Math.max(...widths))
    expect(peak).toBeGreaterThan(0)
    expect(layout.lines[0].text.startsWith('starlink mini')).toBe(true)
  })

  it('ends with an ellipsis when the text does not fit, and stays above the status area', () => {
    const layout = flowText(title.repeat(4), W, H, measure)
    expect(layout.truncated).toBe(true)
    expect(layout.lines.at(-1)!.text.endsWith('…')).toBe(true)
    for (const line of layout.lines) expect(line.y).toBeLessThanOrEqual(H - 30)
  })

  it('collapses whitespace and breaks a word longer than a line', () => {
    const layout = flowText('a\n\n' + 'x'.repeat(80), W, H, measure)
    expect(layout.lines[0].text.startsWith('a')).toBe(true)
    for (const line of layout.lines) expect(measure(line.text)).toBeLessThanOrEqual(line.width + 1e-9)
  })

  it('handles empty text', () => {
    expect(flowText('', W, H, measure)).toEqual({ lines: [], truncated: false })
  })
})

describe('fitStatus', () => {
  it('ellipsizes a long status to half the cell width', () => {
    const fitted = fitStatus('Needs you · question · 12 messages', W, measure)
    expect(measure(fitted)).toBeLessThanOrEqual(W / 2 - 20)
    expect(fitted.endsWith('…')).toBe(true)
  })
})

describe('vertical centring', () => {
  it('centres a short title in the space above the status', () => {
    const layout = flowText('starlink mini', W, H, measure)
    expect(layout.lines).toHaveLength(1)
    const block = 15
    const mid = (layout.lines[0].y - 12 * 0.8 + layout.lines[0].y - 12 * 0.8 + block) / 2
    expect(Math.abs(mid - (14 + (H - 30)) / 2)).toBeLessThan(1)
  })
  it('keeps a long title fitting and still ellipsized', () => {
    const layout = flowText('word '.repeat(200), W, H, measure)
    expect(layout.truncated).toBe(true)
    for (const line of layout.lines) expect(measure(line.text)).toBeLessThanOrEqual(line.width + 1e-9)
  })
})

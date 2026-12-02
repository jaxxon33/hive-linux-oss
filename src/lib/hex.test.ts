import { describe, expect, it } from 'vitest'
import { DEFAULT_HEX, HEX_ASPECT, gridSize, hexLayout, hexMetrics, hexPoints, hiveGridFit, neighbor } from './hex'

const S = DEFAULT_HEX.spacing
const widthOf = (n: number, w: number) => (n - 1) * (0.75 * w + S) + w

describe('hexMetrics', () => {
  it('picks many columns on a wide window and shrinks cells (never grows them) to fill the width', () => {
    const m = hexMetrics(1200)
    expect(m.columns).toBeGreaterThan(3)
    expect(m.cellWidth).toBeLessThanOrEqual(180)
    expect(m.cellWidth).toBeGreaterThan(150)
    expect(widthOf(m.columns, m.cellWidth)).toBeCloseTo(1200 - 2 * DEFAULT_HEX.padding, 6)
  })

  it('never goes below two columns and shrinks cells to fit a narrow window', () => {
    const m = hexMetrics(300)
    expect(m.columns).toBe(2)
    expect(m.cellWidth).toBeLessThan(180)
    expect(widthOf(m.columns, m.cellWidth)).toBeLessThanOrEqual(300 - 2 * DEFAULT_HEX.padding + 1e-9)
  })
})

describe('hexLayout', () => {
  it('interlocks flat-top columns: odd columns drop half a cell, columns overlap by a quarter width', () => {
    const w = 100
    const h = w * HEX_ASPECT
    const layout = hexLayout(7, w, 3)
    const [a, b, c, d] = layout.cells
    expect(a.x).toBe(0)
    expect(a.y).toBe(DEFAULT_HEX.gridVerticalPadding)
    expect(b.x - a.x).toBeCloseTo(0.75 * w + S)
    expect(b.y - a.y).toBeCloseTo((h + S) / 2)
    expect(c.y).toBeCloseTo(a.y)
    expect(d.row).toBe(1)
    expect(d.x).toBe(0)
    expect(d.y - a.y).toBeCloseTo(h + S)
  })

  it('reports a size that contains every cell', () => {
    const layout = hexLayout(20, 120, 6)
    for (const cell of layout.cells) {
      expect(cell.x + layout.cellWidth).toBeLessThanOrEqual(layout.width + 1e-9)
      expect(cell.y + layout.cellHeight).toBeLessThanOrEqual(layout.height + 1e-9)
    }
  })

  it('handles zero and one cell', () => {
    expect(hexLayout(0, 100, 3).cells).toHaveLength(0)
    const one = gridSize(1, 100, 3)
    expect(one.width).toBe(100)
    expect(one.height).toBeCloseTo(100 * HEX_ASPECT + 2 * DEFAULT_HEX.gridVerticalPadding)
  })
})

describe('hiveGridFit', () => {
  it('keeps the requested columns and scale 1 when fit is off', () => {
    const f = hiveGridFit(10, 180, 3, { width: 390, height: 700 }, false)
    expect(f.columns).toBe(3)
    expect(f.scale).toBe(1)
  })

  it('chooses the column count that lets the whole hive fit and scales to the viewport', () => {
    const viewport = { width: 390, height: 700 }
    const f = hiveGridFit(30, 180, 3, viewport, true)
    expect(f.scale).toBeLessThanOrEqual(1)
    expect(f.width * f.scale).toBeLessThanOrEqual(viewport.width + 1e-6)
    expect(f.height * f.scale).toBeLessThanOrEqual(viewport.height + 1e-6)
    const scaleFor = (cols: number) => {
      const s = gridSize(30, 180, cols)
      return Math.min(1, viewport.width / s.width, viewport.height / s.height)
    }
    for (let cols = 1; cols <= 30; cols++) expect(scaleFor(cols)).toBeLessThanOrEqual(f.scale + 1e-9)
  })

  it('does not scale up past 1 for a tiny hive', () => {
    expect(hiveGridFit(1, 180, 3, { width: 2000, height: 2000 }, true).scale).toBe(1)
  })
})

describe('hexPoints', () => {
  it('is a flat-top hexagon', () => {
    expect(hexPoints(100, 80)).toBe('25,0 75,0 100,40 75,80 25,80 0,40')
  })
})

describe('neighbor (arrow keys)', () => {
  const cells = hexLayout(7, 100, 3).cells
  it('moves along a row', () => {
    expect(neighbor(cells, 0, 'right')).toBe(1)
    expect(neighbor(cells, 1, 'left')).toBe(0)
  })
  it('moves between rows', () => {
    expect(neighbor(cells, 0, 'down')).toBe(3)
    expect(neighbor(cells, 3, 'up')).toBe(0)
  })
})

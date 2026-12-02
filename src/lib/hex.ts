/**
 * Hexagon hive geometry (ports of Hex.swift's HexGrid, HiveGridFit.swift and
 * HiveGridMetrics from HiveViews.swift). Flat-top cells (a flat edge at the top),
 * laid out row by row; odd columns drop half a cell so the columns interlock.
 */

export const HEX_ASPECT = Math.sqrt(3) / 2 // height / width of a flat-top hexagon

/** Horizontal distance between neighbouring column origins, before spacing. */
const COLUMN_STEP = 0.75

export interface HexConstants {
  /** Gap between cells. */
  spacing: number
  /** Outer page padding (subtracted before choosing columns). */
  padding: number
  /** Padding inside the grid, horizontally. */
  gridPadding: number
  /** Padding inside the grid, vertically. */
  gridVerticalPadding: number
  /** Largest cell width. */
  baseCell: number
}

export const DEFAULT_HEX: HexConstants = {
  spacing: 8,
  padding: 16,
  gridPadding: 0,
  gridVerticalPadding: 8,
  baseCell: 180,
}

export interface HexMetrics {
  columns: number
  cellWidth: number
}

/** Grid width of `columns` interlocked flat-top columns of `cellWidth`. */
const columnsWidth = (columns: number, cellWidth: number, spacing: number) =>
  (columns - 1) * (COLUMN_STEP * cellWidth + spacing) + cellWidth

/**
 * Pick the column count closest to full-size cells (at least two), then shrink
 * cells so the interlocked columns fill the width without running off it.
 */
export function hexMetrics(width: number, c: HexConstants = DEFAULT_HEX): HexMetrics {
  const available = width - 2 * c.padding - 2 * c.gridPadding
  const fit = (available - c.baseCell) / (COLUMN_STEP * c.baseCell + c.spacing) + 1
  const columns = Math.max(2, Math.round(fit))
  const n = columns
  const cellWidth = Math.min(c.baseCell, (available - (n - 1) * c.spacing) / (COLUMN_STEP * (n - 1) + 1))
  return { columns, cellWidth }
}

export const cellHeight = (cellWidth: number) => cellWidth * HEX_ASPECT

export interface HexCell {
  index: number
  row: number
  col: number
  x: number
  y: number
}

export interface HexLayout {
  cells: HexCell[]
  width: number
  height: number
  cellWidth: number
  cellHeight: number
  columns: number
}

/** Size of the whole grid for `count` cells in `columns` columns. */
export function gridSize(count: number, cellWidth: number, columns: number, c: HexConstants = DEFAULT_HEX) {
  const rows = Math.max(1, Math.ceil(count / columns))
  const used = Math.min(columns, Math.max(1, count))
  const width = columnsWidth(used, cellWidth, c.spacing) + 2 * c.gridPadding
  const h = cellHeight(cellWidth)
  const drop = used > 1 ? (h + c.spacing) / 2 : 0
  const height = rows * h + (rows - 1) * c.spacing + drop + 2 * c.gridVerticalPadding
  return { width, height }
}

export function hexLayout(count: number, cellWidth: number, columns: number, c: HexConstants = DEFAULT_HEX): HexLayout {
  const h = cellHeight(cellWidth)
  const cells: HexCell[] = []
  for (let index = 0; index < count; index++) {
    const row = Math.floor(index / columns)
    const col = index % columns
    const drop = col % 2 === 0 ? 0 : (h + c.spacing) / 2
    cells.push({
      index,
      row,
      col,
      x: c.gridPadding + col * (COLUMN_STEP * cellWidth + c.spacing),
      y: c.gridVerticalPadding + drop + row * (h + c.spacing),
    })
  }
  const { width, height } = gridSize(count, cellWidth, columns, c)
  return { cells, width, height, cellWidth, cellHeight: h, columns }
}

export interface HexFit {
  columns: number
  width: number
  height: number
  scale: number
}

/**
 * Choose the largest cells that let the whole hive fit the viewport. Zoom is
 * applied afterwards, so pinching/zooming never rearranges the cells.
 */
export function hiveGridFit(
  count: number,
  cellWidth: number,
  columns: number,
  viewport: { width: number; height: number },
  fitsScreen: boolean,
  c: HexConstants = DEFAULT_HEX,
): HexFit {
  const fit = (s: { width: number; height: number }) =>
    Math.min(1, Math.max(1, viewport.width) / s.width, Math.max(1, viewport.height) / s.height)
  let chosen = Math.max(1, columns)
  if (fitsScreen) {
    chosen = 1
    for (let candidate = 1; candidate <= Math.max(1, count); candidate++) {
      if (fit(gridSize(count, cellWidth, candidate, c)) > fit(gridSize(count, cellWidth, chosen, c))) chosen = candidate
    }
  }
  const size = gridSize(count, cellWidth, chosen, c)
  return { columns: chosen, width: size.width, height: size.height, scale: fitsScreen ? fit(size) : 1 }
}

/** SVG polygon points for a flat-top hexagon filling w x h. */
export function hexPoints(w: number, h: number): string {
  const pts = [
    [w / 4, 0],
    [(w * 3) / 4, 0],
    [w, h / 2],
    [(w * 3) / 4, h],
    [w / 4, h],
    [0, h / 2],
  ]
  return pts.map(([x, y]) => `${round(x)},${round(y)}`).join(' ')
}

const round = (n: number) => Math.round(n * 100) / 100

export type Direction = 'left' | 'right' | 'up' | 'down'

/** Arrow-key navigation: the nearest cell centre in the pressed direction. */
export function neighbor(cells: HexCell[], from: number, dir: Direction): number | null {
  const origin = cells[from]
  if (!origin) return null
  let best: number | null = null
  let bestScore = Infinity
  for (const cell of cells) {
    if (cell.index === from) continue
    const dx = cell.x - origin.x
    const dy = cell.y - origin.y
    const along = dir === 'left' ? -dx : dir === 'right' ? dx : dir === 'up' ? -dy : dy
    const across = dir === 'left' || dir === 'right' ? dy : dx
    if (along <= 0.5) continue
    // Prefer cells straight ahead; penalise sideways drift.
    const score = along + Math.abs(across)
    if (score < bestScore) {
      bestScore = score
      best = cell.index
    }
  }
  return best
}

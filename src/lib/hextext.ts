/**
 * Upright text that follows a flat-top hexagon's sloping sides (port of the
 * Mac app's HexTextLayout): each line gets the width of the narrowest
 * cross-section across its glyph band, so lines widen toward the middle and
 * narrow below it. Text that doesn't fit ends with an ellipsis.
 */

export interface FlowOptions {
  fontSize: number
  lineHeight: number
  /** Space above the first line. */
  top: number
  /** Lines stop above this distance from the bottom (room for the status). */
  bottom: number
  /** Extra inset from the sloping edges. */
  margin: number
}

export const DEFAULT_FLOW: FlowOptions = { fontSize: 12, lineHeight: 15, top: 14, bottom: 30, margin: 10 }

export interface FlowLine {
  text: string
  /** Baseline, from the top of the cell. */
  y: number
  /** Width the line was fitted into. */
  width: number
}

export interface FlowLayout {
  lines: FlowLine[]
  truncated: boolean
}

/** Horizontal room inside a flat-top hexagon for a band from `top` to `bottom` (y down). */
export function bandWidth(w: number, h: number, top: number, bottom: number, margin: number): number {
  if (h <= 0) return 0
  const inset = (y: number) => margin + (w / 4) * Math.abs((2 * Math.min(h, Math.max(0, y))) / h - 1)
  return Math.max(0, w - 2 * Math.max(inset(top), inset(bottom)))
}

const ELLIPSIS = '…'

function ellipsize(text: string, width: number, measure: (s: string) => number): string {
  if (measure(text) <= width) return text
  let cut = text
  while (cut.length > 0 && measure(cut.trimEnd() + ELLIPSIS) > width) cut = cut.slice(0, -1)
  return cut.length > 0 ? cut.trimEnd() + ELLIPSIS : ELLIPSIS
}

/**
 * Lay out `title` inside a w×h flat-top hexagon, centred horizontally and
 * vertically in the space above the status line. Moving the block toward the
 * middle widens its lines, so the line count can only fall; a few passes settle.
 */
export function flowText(
  title: string,
  w: number,
  h: number,
  measure: (s: string) => number,
  o: FlowOptions = DEFAULT_FLOW,
): FlowLayout {
  let layout = flowFrom(title, w, h, measure, o, o.top)
  for (let pass = 0; pass < 4 && layout.lines.length > 0; pass++) {
    const block = layout.lines.length * o.lineHeight
    const start = o.top + Math.max(0, (h - o.bottom - o.top - block) / 2)
    const next = flowFrom(title, w, h, measure, o, start)
    if (next.lines.length < layout.lines.length || next.truncated !== layout.truncated) {
      layout = next
      continue
    }
    return next
  }
  return layout
}

function flowFrom(
  title: string,
  w: number,
  h: number,
  measure: (s: string) => number,
  o: FlowOptions,
  top: number,
): FlowLayout {
  // A cell is a compact preview; paragraph breaks become word spaces.
  const words = title.split(/\s+/).filter(Boolean)
  const ascent = o.fontSize * 0.8
  const descent = o.fontSize * 0.2
  const lines: FlowLine[] = []
  let baseline = top + ascent
  let i = 0
  let truncated = false
  while (i < words.length && baseline + descent <= h - o.bottom) {
    const width = bandWidth(w, h, baseline - ascent, baseline + descent, o.margin)
    if (width <= 0) break
    const isLast = baseline + o.lineHeight + descent > h - o.bottom
    let line = ''
    while (i < words.length) {
      const candidate = line ? `${line} ${words[i]}` : words[i]
      if (measure(candidate) <= width) {
        line = candidate
        i++
        continue
      }
      if (!line) {
        // A single word wider than the line: break it by characters.
        let part = ''
        for (const ch of words[i]) {
          if (measure(part + ch) > width) break
          part += ch
        }
        if (!part) part = words[i][0]
        words[i] = words[i].slice(part.length)
        line = part
      }
      break
    }
    if (isLast && i < words.length) {
      line = ellipsize(`${line} ${words.slice(i).join(' ')}`, width, measure)
      truncated = true
      i = words.length
    }
    lines.push({ text: line, y: baseline, width })
    baseline += o.lineHeight
  }
  if (i < words.length) truncated = true
  return { lines, truncated }
}

/** Fit the status line into the bottom middle of the cell. */
export function fitStatus(status: string, w: number, measure: (s: string) => number): string {
  return ellipsize(status, Math.max(0, w / 2 - 20), measure)
}

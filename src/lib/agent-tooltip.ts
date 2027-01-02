/** Press-and-hold controller and viewport-safe placement for AgentTile quota tooltips. */

export const LONG_PRESS_MS = 450
export const MOVE_CANCEL_PX = 10
export const CLICK_SUPPRESS_MS = 400

export interface LongPressController {
  start(x: number, y: number, onTrigger: () => void): void
  move(x: number, y: number): void
  end(): void
  cancel(): void
  /** True once after a hold fired, so the trailing synthetic click does not toggle the tile. */
  consumeClick(): boolean
  /** True while a hold timer is pending or just fired (used to block native touch context menus). */
  isHolding(): boolean
}

export function createLongPress(
  delayMs = LONG_PRESS_MS,
  moveCancelPx = MOVE_CANCEL_PX,
): LongPressController {
  let timer: ReturnType<typeof setTimeout> | null = null
  let suppressTimer: ReturnType<typeof setTimeout> | null = null
  let origin: { x: number; y: number } | null = null
  let triggered = false

  function clearTimer() {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    origin = null
  }

  function clearSuppressTimer() {
    if (suppressTimer !== null) {
      clearTimeout(suppressTimer)
      suppressTimer = null
    }
  }

  return {
    start(x, y, onTrigger) {
      clearTimer()
      clearSuppressTimer()
      triggered = false
      origin = { x, y }
      timer = setTimeout(() => {
        timer = null
        origin = null
        triggered = true
        onTrigger()
      }, delayMs)
    },
    move(x, y) {
      if (!origin) return
      if (Math.hypot(x - origin.x, y - origin.y) > moveCancelPx) clearTimer()
    },
    end() {
      clearTimer()
      if (triggered) {
        clearSuppressTimer()
        suppressTimer = setTimeout(() => {
          suppressTimer = null
          triggered = false
        }, CLICK_SUPPRESS_MS)
      }
    },
    cancel() {
      clearTimer()
      clearSuppressTimer()
      triggered = false
    },
    consumeClick() {
      if (!triggered) return false
      clearSuppressTimer()
      triggered = false
      return true
    },
    isHolding() {
      return timer !== null || triggered
    },
  }
}

export interface TileRect {
  left: number
  right: number
  top: number
  width: number
  height: number
  bottom: number
}

export interface TooltipPlacement {
  left: number
  top: number
  place: 'above' | 'below'
  align: 'start' | 'center' | 'end'
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/**
 * Place the tooltip relative to the tile without clipping off narrow viewports.
 * Flips below near the top edge, and anchors left/right near horizontal screen edges.
 */
export function tooltipPosition(
  rect: TileRect,
  viewportWidth: number,
  viewportHeight: number,
  edgeMargin = 12,
  gap = 8,
  maxWidth = 280,
): TooltipPlacement {
  const usableHalf = Math.min(maxWidth / 2, Math.max(0, (viewportWidth - edgeMargin * 2) / 2))
  const center = rect.left + rect.width / 2
  const minX = Math.min(edgeMargin, viewportWidth / 2)
  const maxX = Math.max(minX, viewportWidth - edgeMargin)

  let align: TooltipPlacement['align'] = 'center'
  let left = Math.round(center)
  if (center - usableHalf < edgeMargin) {
    align = 'start'
    left = Math.round(clamp(rect.left, minX, maxX))
  } else if (center + usableHalf > viewportWidth - edgeMargin) {
    align = 'end'
    left = Math.round(clamp(rect.right, minX, maxX))
  }

  const place: TooltipPlacement['place'] = rect.top < 56 && rect.bottom + 56 <= viewportHeight ? 'below' : 'above'
  const top = Math.round(place === 'below' ? rect.bottom + gap : Math.max(gap, rect.top - gap))
  return { left, top, place, align }
}

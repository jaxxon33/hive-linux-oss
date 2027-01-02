import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLICK_SUPPRESS_MS, createLongPress, LONG_PRESS_MS, tooltipPosition } from './agent-tooltip'

describe('agent quota long-press controller', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('does not trigger or suppress click on a short tap', () => {
    const lp = createLongPress()
    const onTrigger = vi.fn()
    lp.start(20, 20, onTrigger)
    vi.advanceTimersByTime(LONG_PRESS_MS - 1)
    lp.end()
    vi.advanceTimersByTime(100)
    expect(onTrigger).not.toHaveBeenCalled()
    expect(lp.consumeClick()).toBe(false)
    expect(lp.isHolding()).toBe(false)
  })

  it('triggers after the hold threshold and suppresses only the trailing click', () => {
    const lp = createLongPress()
    const onTrigger = vi.fn()
    lp.start(50, 50, onTrigger)
    expect(lp.isHolding()).toBe(true)
    vi.advanceTimersByTime(LONG_PRESS_MS)
    expect(onTrigger).toHaveBeenCalledTimes(1)
    lp.end()
    expect(lp.consumeClick()).toBe(true)
    expect(lp.consumeClick()).toBe(false)
    expect(lp.isHolding()).toBe(false)
  })

  it('tolerates small finger jitter but cancels when scrolling past the move threshold', () => {
    const lp = createLongPress()
    const onTrigger = vi.fn()
    lp.start(100, 100, onTrigger)
    lp.move(105, 105) // ~7.07px <= 10px
    vi.advanceTimersByTime(LONG_PRESS_MS)
    expect(onTrigger).toHaveBeenCalledTimes(1)

    onTrigger.mockClear()
    lp.start(100, 100, onTrigger)
    lp.move(115, 100) // 15px > 10px
    vi.advanceTimersByTime(LONG_PRESS_MS)
    expect(onTrigger).not.toHaveBeenCalled()
    expect(lp.consumeClick()).toBe(false)
  })


  it('expires click suppression if the browser omits a synthetic click after release', () => {
    const lp = createLongPress()
    lp.start(10, 10, vi.fn())
    vi.advanceTimersByTime(LONG_PRESS_MS)
    lp.end()
    vi.advanceTimersByTime(CLICK_SUPPRESS_MS)
    expect(lp.consumeClick()).toBe(false)
    expect(lp.isHolding()).toBe(false)
  })

  it('cancel clears a triggered hold without suppressing future clicks', () => {
    const lp = createLongPress()
    const onTrigger = vi.fn()
    lp.start(10, 10, onTrigger)
    vi.advanceTimersByTime(LONG_PRESS_MS)
    lp.cancel()
    expect(lp.consumeClick()).toBe(false)
    expect(lp.isHolding()).toBe(false)
  })
})

describe('tooltipPosition', () => {
  it('centers above the tile when there is horizontal and vertical room', () => {
    const pos = tooltipPosition({ left: 300, right: 440, top: 200, width: 140, height: 48, bottom: 248 }, 800, 800)
    expect(pos).toEqual({ left: 370, top: 192, place: 'above', align: 'center' })
  })

  it('flips below when the tile is near the top edge', () => {
    const pos = tooltipPosition({ left: 300, right: 440, top: 20, width: 140, height: 48, bottom: 68 }, 800, 800)
    expect(pos).toEqual({ left: 370, top: 76, place: 'below', align: 'center' })
  })

  it('anchors left or right near viewport edges so wide tooltips never clip off-screen', () => {
    const nearLeft = tooltipPosition({ left: 16, right: 156, top: 200, width: 140, height: 48, bottom: 248 }, 360, 800)
    expect(nearLeft).toEqual({ left: 16, top: 192, place: 'above', align: 'start' })

    const nearRight = tooltipPosition({ left: 204, right: 344, top: 200, width: 140, height: 48, bottom: 248 }, 360, 800)
    expect(nearRight).toEqual({ left: 344, top: 192, place: 'above', align: 'end' })

    const offLeft = tooltipPosition({ left: -20, right: 120, top: 200, width: 140, height: 48, bottom: 248 }, 360, 800)
    expect(offLeft).toEqual({ left: 12, top: 192, place: 'above', align: 'start' })
  })
})

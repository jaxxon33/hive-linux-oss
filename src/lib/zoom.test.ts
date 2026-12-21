import { describe, expect, it } from 'vitest'
import { clamp, fitScale, FITTED, isFitted, maxZoom, pan, step, STEP, zoomAt } from './zoom'

const box = { w: 800, h: 600 }

describe('image zoom', () => {
  it('fits a large image inside the room and leaves a small one at its own size', () => {
    expect(fitScale({ w: 1920, h: 1320 }, { w: 1000, h: 800 })).toBeCloseTo(1000 / 1920)
    expect(fitScale({ w: 585, h: 1266 }, { w: 1000, h: 800 })).toBeCloseTo(800 / 1266)
    expect(fitScale({ w: 300, h: 200 }, { w: 1000, h: 800 })).toBe(1)
  })

  it('allows 8× the fitted size, more when the image was shrunk a lot', () => {
    expect(maxZoom(1)).toBe(8)
    expect(maxZoom(0.25)).toBe(16)
  })

  it('keeps the point under the cursor still while zooming', () => {
    const v = zoomAt(FITTED, 2, 200, 150, box, 8)
    expect(v.z).toBe(2)
    // The image point under the cursor was (200, 150); it is still under (200, 150).
    expect((200 - v.x) / v.z).toBeCloseTo(200)
    expect((150 - v.y) / v.z).toBeCloseTo(150)
  })

  it('steps about the middle, stops at the limits, and returns to fitted', () => {
    let v = step(FITTED, STEP, box, 8)
    v = step(v, STEP, box, 8)
    expect(v.z).toBeCloseTo(2.25)
    expect(v.x).toBeCloseTo(400 - 400 * 2.25)
    for (let n = 0; n < 20; n++) v = step(v, STEP, box, 8)
    expect(v.z).toBe(8)
    for (let n = 0; n < 20; n++) v = step(v, 1 / STEP, box, 8)
    expect(isFitted(v)).toBe(true)
    expect(v).toEqual({ z: 1, x: 0, y: 0 })
  })

  it('does not let the image be dragged away from the edges', () => {
    const zoomed = step(FITTED, 2, box, 8)
    expect(pan(zoomed, 10_000, 10_000, box, 8)).toEqual({ z: 2, x: 0, y: 0 })
    expect(pan(zoomed, -10_000, -10_000, box, 8)).toEqual({ z: 2, x: -800, y: -600 })
    expect(pan(FITTED, 50, 50, box, 8)).toEqual(FITTED)
    expect(clamp({ z: 0.5, x: 3, y: 3 }, box, 8)).toEqual(FITTED)
  })
})

/**
 * The full-size image viewer's zoom. `z` is relative to the fitted size (1 = the whole image
 * shows); `x` and `y` move the image's top-left corner inside a `w` × `h` box, in pixels.
 */
export interface ZoomView { z: number; x: number; y: number }
export interface Box { w: number; h: number }

export const STEP = 1.5
/** Double-click or double-tap on a fitted image. */
export const DOUBLE = 2.5
export const FITTED: ZoomView = { z: 1, x: 0, y: 0 }

/** The largest zoom: 8× the fitted size, and at least 4 image pixels per screen pixel. */
export function maxZoom(fitScale: number): number {
  return Math.max(8, fitScale > 0 ? 4 / fitScale : 8)
}

/** Keep the zoom in range and the image covering the box, so no edge drifts inside it. */
export function clamp(view: ZoomView, box: Box, max: number): ZoomView {
  const z = Math.min(max, Math.max(1, view.z))
  const x = Math.min(0, Math.max(box.w - box.w * z, view.x))
  const y = Math.min(0, Math.max(box.h - box.h * z, view.y))
  return { z, x, y }
}

/** Zoom by `factor`, keeping the image point under (px, py) where it is. */
export function zoomAt(view: ZoomView, factor: number, px: number, py: number, box: Box, max: number): ZoomView {
  const z = Math.min(max, Math.max(1, view.z * factor))
  const k = z / view.z
  return clamp({ z, x: px - (px - view.x) * k, y: py - (py - view.y) * k }, box, max)
}

/** Zoom about the middle of the box, as the buttons and keys do. */
export const step = (view: ZoomView, factor: number, box: Box, max: number) => zoomAt(view, factor, box.w / 2, box.h / 2, box, max)

export const pan = (view: ZoomView, dx: number, dy: number, box: Box, max: number) => clamp({ ...view, x: view.x + dx, y: view.y + dy }, box, max)

export const isFitted = (view: ZoomView) => view.z <= 1.001

/** Fitted size of an image within the room available; small images are not enlarged. */
export function fitScale(natural: Box, room: Box): number {
  if (natural.w <= 0 || natural.h <= 0) return 1
  return Math.min(1, room.w / natural.w, room.h / natural.h)
}

<script lang="ts">
  import { untrack } from 'svelte'
  import { DOUBLE, FITTED, clamp, fitScale, isFitted, maxZoom, pan, step, STEP, zoomAt, type ZoomView } from '../lib/zoom'

  // The full-size image, opened fitted. Pinch (touch or trackpad), Ctrl+scroll, double-click or
  // double-tap, the buttons and + / − / 0 zoom; once enlarged, drag or scroll to move around.
  let { src, alt }: { src: string; alt: string } = $props()

  let natural = $state({ w: 0, h: 0 })
  let room = $state(measureRoom())
  let view = $state<ZoomView>(FITTED)
  let frame = $state<HTMLDivElement>()

  const scale = $derived(fitScale(natural, room))
  const box = $derived({ w: Math.round(natural.w * scale), h: Math.round(natural.h * scale) })
  const max = $derived(maxZoom(scale))
  const fitted = $derived(isFitted(view))
  const percent = $derived(Math.round(view.z * scale * 100))

  /** Room inside the modal: the window less its margins, header and the zoom buttons. */
  function measureRoom() {
    return { w: Math.max(120, window.innerWidth - 72), h: Math.max(120, window.innerHeight - 190) }
  }

  // The window resized: keep the same part of the image in view.
  let lastBox = { w: 0, h: 0 }
  $effect(() => {
    const b = box
    if (lastBox.w > 0 && b.w > 0 && (b.w !== lastBox.w || b.h !== lastBox.h)) {
      const v = untrack(() => view)
      view = clamp({ z: v.z, x: v.x * (b.w / lastBox.w), y: v.y * (b.h / lastBox.h) }, b, max)
    }
    lastBox = b
  })

  const local = (e: { clientX: number; clientY: number }) => {
    const r = frame!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const toggle = (p: { x: number; y: number }) => (view = fitted ? zoomAt(view, DOUBLE, p.x, p.y, box, max) : FITTED)
  const zoomBy = (factor: number) => (view = step(view, factor, box, max))

  // Touch and pen: one finger drags, two pinch; a quick second tap toggles the zoom.
  const pointers = new Map<number, { x: number; y: number }>()
  let travel = 0
  let gesture = false
  let lastTap = { t: 0, x: 0, y: 0 }
  // Browsers also send dblclick for a double-tap; only a mouse uses it.
  let lastPointer = 'mouse'

  function down(e: PointerEvent) {
    lastPointer = e.pointerType
    if (e.pointerType === 'mouse' && e.button !== 0) return
    frame!.setPointerCapture(e.pointerId)
    pointers.set(e.pointerId, local(e))
    if (pointers.size === 1) { travel = 0; gesture = false } else gesture = true
  }

  function move(e: PointerEvent) {
    const prev = pointers.get(e.pointerId)
    if (!prev) return
    const now = local(e)
    travel += Math.hypot(now.x - prev.x, now.y - prev.y)
    if (pointers.size === 1) {
      if (!fitted) view = pan(view, now.x - prev.x, now.y - prev.y, box, max)
    } else if (pointers.size === 2) {
      const other = [...pointers].find(([id]) => id !== e.pointerId)![1]
      const before = Math.hypot(prev.x - other.x, prev.y - other.y)
      const after = Math.hypot(now.x - other.x, now.y - other.y)
      const m0 = { x: (prev.x + other.x) / 2, y: (prev.y + other.y) / 2 }
      const m1 = { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 }
      if (before > 0) view = pan(zoomAt(view, after / before, m0.x, m0.y, box, max), m1.x - m0.x, m1.y - m0.y, box, max)
    }
    pointers.set(e.pointerId, now)
  }

  function up(e: PointerEvent) {
    const p = pointers.get(e.pointerId)
    pointers.delete(e.pointerId)
    // A mouse double-clicks instead (dblclick below).
    if (!p || gesture || travel > 12 || e.type === 'pointercancel' || e.pointerType === 'mouse') return
    const t = performance.now()
    if (t - lastTap.t < 350 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 40) {
      toggle(p)
      lastTap = { t: 0, x: 0, y: 0 }
    } else lastTap = { t, x: p.x, y: p.y }
  }

  // Not passive, so Ctrl+scroll can stop the page zooming and scrolling can move the image.
  $effect(() => {
    const el = frame
    if (!el) return
    const wheel = (e: WheelEvent) => {
      const lines = e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? 400 : 1
      if (e.ctrlKey || e.metaKey) {
        // A trackpad pinch arrives as Ctrl+scroll with small steps; a mouse wheel sends larger ones.
        e.preventDefault()
        const p = local(e)
        view = zoomAt(view, Math.exp(Math.max(-0.5, Math.min(0.5, -e.deltaY * lines * 0.01))), p.x, p.y, box, max)
      } else if (!fitted) {
        e.preventDefault()
        view = pan(view, -e.deltaX * lines, -e.deltaY * lines, box, max)
      }
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  })

  function onkeydown(e: KeyboardEvent) {
    const t = e.target as HTMLElement | null
    if (e.altKey || t?.closest('input, textarea, [contenteditable]')) return
    if (e.key === '+' || e.key === '=') zoomBy(STEP)
    else if (e.key === '-') zoomBy(1 / STEP)
    else if (e.key === '0') view = FITTED
    else return
    e.preventDefault()
    e.stopPropagation()
  }
</script>

<svelte:window onresize={() => (room = measureRoom())} {onkeydown} />

<div class="zoom-tools">
  <button class="btn" onclick={() => zoomBy(1 / STEP)} disabled={fitted} aria-label="Zoom out" title="Zoom out (−)" data-testid="image-zoom-out">−</button>
  <button class="btn" onclick={() => (view = FITTED)} disabled={fitted} title="Fit (0)" data-testid="image-fit">Fit</button>
  <button class="btn" onclick={() => zoomBy(STEP)} disabled={view.z >= max * 0.999} aria-label="Zoom in" title="Zoom in (+)" data-testid="image-zoom-in">+</button>
  <span class="muted" data-testid="image-zoom-level">{fitted ? 'Fitted' : `${percent}%`}</span>
</div>
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="zoom-view"
  class:zoomed={!fitted}
  bind:this={frame}
  style:width="{box.w}px"
  style:height="{box.h}px"
  onpointerdown={down}
  onpointermove={move}
  onpointerup={up}
  onpointercancel={up}
  ondblclick={(e) => lastPointer === 'mouse' && toggle(local(e))}
  data-testid="image-viewer"
  data-zoom={view.z.toFixed(3)}
>
  <img
    {src}
    {alt}
    draggable="false"
    onload={(e) => {
      const img = e.currentTarget as HTMLImageElement
      natural = { w: img.naturalWidth, h: img.naturalHeight }
    }}
    style:width="{box.w}px"
    style:height="{box.h}px"
    style:transform="translate({view.x}px, {view.y}px) scale({view.z})"
  />
</div>

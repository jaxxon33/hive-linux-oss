<script lang="ts" module>
  export interface HexItem {
    key: string
    title: string
    big?: string
    sub?: string
    ink?: string
    fill: string
    label: string
    onclick: () => void
    /** Flow the title along the hexagon's sides (thread cells). */
    flow?: boolean
    working?: boolean
  }
</script>

<script lang="ts">
  import { hexLayout, hexMetrics, hexPoints, hiveGridFit, neighbor, type Direction } from '../lib/hex'
  import { PALETTE } from '../lib/tone'
  import { DEFAULT_FLOW, fitStatus, flowText } from '../lib/hextext'

  const FONT = "system-ui, 'Inter', 'Cantarell', sans-serif"
  let measureCtx: CanvasRenderingContext2D | null = null
  function measurer(font: string): (s: string) => number {
    measureCtx ??= document.createElement('canvas').getContext('2d')
    return (text: string) => {
      if (!measureCtx) return text.length * 7
      measureCtx.font = font
      return measureCtx.measureText(text).width
    }
  }
  const measureTitle = measurer(`500 ${DEFAULT_FLOW.fontSize}px ${FONT}`)
  const measureStatus = measurer(`600 10px ${FONT}`)

  let { items, fit = false, baseCell = 170 }: { items: HexItem[]; fit?: boolean; baseCell?: number } = $props()

  let width = $state(900)
  let height = $state(600)

  const constants = $derived({ spacing: 8, padding: 0, gridPadding: 0, gridVerticalPadding: 8, baseCell })
  const metrics = $derived(hexMetrics(width, constants))
  const fitted = $derived(hiveGridFit(items.length, metrics.cellWidth, metrics.columns, { width, height }, fit, constants))
  const layout = $derived(hexLayout(items.length, metrics.cellWidth, fitted.columns, constants))

  let container: HTMLDivElement | undefined = $state()

  function onkeydown(e: KeyboardEvent) {
    const dirs: Record<string, Direction> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }
    const dir = dirs[e.key]
    if (!dir || !container) return
    const buttons = [...container.querySelectorAll<HTMLButtonElement>('button.hex')]
    const from = buttons.indexOf(document.activeElement as HTMLButtonElement)
    if (from < 0) return
    const to = neighbor(layout.cells, from, dir)
    if (to !== null) {
      e.preventDefault()
      buttons[to]?.focus()
    }
  }
</script>

<div class="hive-wrap" bind:clientWidth={width} bind:clientHeight={height}>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="hive"
    bind:this={container}
    {onkeydown}
    style="width:{layout.width}px;height:{layout.height}px;transform:scale({fitted.scale});"
  >
    {#each items as item, i (item.key)}
      {@const cell = layout.cells[i]}
      <button
        class="hex"
        style="left:{cell.x}px;top:{cell.y}px;width:{layout.cellWidth}px;height:{layout.cellHeight}px;"
        aria-label={item.label + (item.working ? ", agent working" : "")}
        data-working={item.working ? "true" : undefined}
        data-testid="hex-{item.key}"
        onclick={item.onclick}
      >
        <svg viewBox="0 0 {layout.cellWidth} {layout.cellHeight}" aria-hidden="true">
          <polygon points={hexPoints(layout.cellWidth, layout.cellHeight)} fill={item.fill} />
          {#if item.working}
            <!-- Owner request (2026-10-09): the quiet pulse was too subtle. A thick ring with
                 dashes running round the cell and a glow; solid with reduced motion. -->
            <g class="working-ring" transform="translate(5 5)">
              <polygon class="working-base" points={hexPoints(layout.cellWidth - 10, layout.cellHeight - 10)} fill="none" stroke={item.ink ?? PALETTE.darkText} stroke-width="7" />
              <polygon class="working-dash" points={hexPoints(layout.cellWidth - 10, layout.cellHeight - 10)} fill="none" stroke={item.ink ?? PALETTE.darkText} stroke-width="7" stroke-linecap="round" stroke-dasharray="24 16" />
            </g>
          {/if}
          {#if item.flow}
            {@const flowed = flowText(item.title, layout.cellWidth, layout.cellHeight, measureTitle)}
            <g class="flow" fill={item.ink ?? PALETTE.darkText}>
              {#each flowed.lines as line, n (n)}
                <text class="flow-line" x={layout.cellWidth / 2} y={line.y}>{line.text}</text>
              {/each}
              {#if item.sub}
                <text class="flow-status" x={layout.cellWidth / 2} y={layout.cellHeight - 14}>
                  {fitStatus(item.sub, layout.cellWidth, measureStatus)}
                </text>
              {/if}
            </g>
          {/if}
        </svg>
        {#if !item.flow}
          <span class="label" style="color:{item.ink ?? PALETTE.darkText}">
            <span class="name">{item.title}</span>
            {#if item.big}<span class="big">{item.big}</span>{/if}
            {#if item.sub}<span class="sub">{item.sub}</span>{/if}
          </span>
        {/if}
      </button>
    {/each}
  </div>
</div>

<style>
  .working-ring {filter:drop-shadow(0 0 6px rgba(255,255,255,.8));}
  :global([data-theme='light']) .working-ring {filter:none;}
  .working-base {opacity:0.35;}
  .working-dash {animation:working-dash 1.2s linear infinite;}
  @keyframes working-dash {to {stroke-dashoffset:-40}}
  @media (prefers-reduced-motion: reduce) {.working-base {opacity:1} .working-dash {display:none}}
</style>

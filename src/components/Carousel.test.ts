import { compile } from 'svelte/compiler'
import { describe, expect, it } from 'vitest'
import carouselSrc from './Carousel.svelte?raw'

describe('Carousel hold grace parity', () => {
  it('compiles cleanly and starts unheld on mount instead of freezing immediately', () => {
    const compiled = compile(carouselSrc, { filename: 'Carousel.svelte', generate: 'client' })
    expect(compiled.warnings).toEqual([])
    expect(carouselSrc).toContain('let steady = $state(false)')
    expect(carouselSrc).not.toContain('untrack(() => inUse)')
    expect(carouselSrc).toContain('scheduleHoldGrace(inUse')
  })
})

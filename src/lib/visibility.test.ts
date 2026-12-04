import { describe, expect, it } from 'vitest'
import { whileVisible } from './visibility'

describe('whileVisible', () => {
  it('runs only while the window is shown', () => {
    const doc = { hidden: false }
    let calls = 0
    const tick = whileVisible(doc, () => calls++)
    tick()
    doc.hidden = true
    tick()
    tick()
    doc.hidden = false
    tick()
    expect(calls).toBe(2)
  })
})

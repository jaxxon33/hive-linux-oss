import { describe, expect, it } from 'vitest'
import { shouldCloseModalOnKey } from './modal-keys'

describe('modal-keys (UX-1)', () => {
  it('closes on Escape when idle and stays open when busy or on other keys', () => {
    expect(shouldCloseModalOnKey('Escape', false)).toBe(true)
    expect(shouldCloseModalOnKey('Escape', true)).toBe(false)
    expect(shouldCloseModalOnKey('Enter', false)).toBe(false)
    expect(shouldCloseModalOnKey('Tab', false)).toBe(false)
  })
})

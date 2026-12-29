import { describe, expect, it, vi } from 'vitest'
import {
  handleModalKeydown,
  registerModal,
  shouldCloseModalOnKey,
  unregisterModal,
} from './modal-keys'

function keyEvent(key: string, mods: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean } = {}) {
  return {
    key,
    ...mods,
    preventDefault: vi.fn(),
    stopImmediatePropagation: vi.fn(),
  }
}

describe('modal-keys (UX-1)', () => {
  it('closes on Escape when idle and stays open when busy or on other keys', () => {
    expect(shouldCloseModalOnKey('Escape', false)).toBe(true)
    expect(shouldCloseModalOnKey('Escape', true)).toBe(false)
    expect(shouldCloseModalOnKey('Enter', false)).toBe(false)
    expect(shouldCloseModalOnKey('Tab', false)).toBe(false)
  })

  it('closes topmost modal on plain Escape and stops propagation so background Escape navigation cannot fire', () => {
    const id = Symbol('shot')
    const onclose = vi.fn()
    registerModal(id)
    try {
      const e = keyEvent('Escape')
      expect(handleModalKeydown(e, { id, busy: false, onclose })).toBe(true)
      expect(onclose).toHaveBeenCalledTimes(1)
      expect(e.preventDefault).toHaveBeenCalledTimes(1)
      expect(e.stopImmediatePropagation).toHaveBeenCalledTimes(1)
    } finally {
      unregisterModal(id)
    }
  })

  it('swallows Escape without closing when busy (e.g. Composer addBusy via hive.modalBusy)', () => {
    const id = Symbol('composer')
    const onclose = vi.fn()
    registerModal(id)
    try {
      const e = keyEvent('Escape')
      expect(handleModalKeydown(e, { id, busy: true, onclose })).toBe(true)
      expect(onclose).not.toHaveBeenCalled()
      expect(e.preventDefault).toHaveBeenCalledTimes(1)
      expect(e.stopImmediatePropagation).toHaveBeenCalledTimes(1)
    } finally {
      unregisterModal(id)
    }
  })

  it('ignores modified Escape and closes stacked modals top-first', () => {
    const base = Symbol('base')
    const top = Symbol('top')
    const onBaseClose = vi.fn()
    const onTopClose = vi.fn()
    registerModal(base)
    registerModal(top)
    try {
      const ctrlEsc = keyEvent('Escape', { ctrlKey: true })
      expect(handleModalKeydown(ctrlEsc, { id: top, busy: false, onclose: onTopClose })).toBe(false)
      expect(onTopClose).not.toHaveBeenCalled()

      const esc1 = keyEvent('Escape')
      expect(handleModalKeydown(esc1, { id: base, busy: false, onclose: onBaseClose })).toBe(false)
      expect(handleModalKeydown(esc1, { id: top, busy: false, onclose: onTopClose })).toBe(true)
      expect(onBaseClose).not.toHaveBeenCalled()
      expect(onTopClose).toHaveBeenCalledTimes(1)

      unregisterModal(top)
      const esc2 = keyEvent('Escape')
      expect(handleModalKeydown(esc2, { id: base, busy: false, onclose: onBaseClose })).toBe(true)
      expect(onBaseClose).toHaveBeenCalledTimes(1)
    } finally {
      unregisterModal(top)
      unregisterModal(base)
    }
  })
})

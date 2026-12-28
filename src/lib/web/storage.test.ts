import { afterEach, describe, expect, it } from 'vitest'
import { compose, imeta } from './relay'
import { actions, drafts, forgetEverything } from './storage'

const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')

function installThrowingStorage() {
  const denied = () => {
    throw new DOMException('Access is denied', 'SecurityError')
  }
  const fake = new Proxy({} as Storage, {
    get: () => denied,
    ownKeys: () => {
      throw new DOMException('Access is denied', 'SecurityError')
    },
  })
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: fake,
  })
}

function installMemoryStorage(initial: Record<string, string> = {}) {
  const data = new Map<string, string>(Object.entries(initial))
  const fake = new Proxy({} as Storage, {
    get(_target, prop) {
      if (prop === 'getItem') return (k: string) => (data.has(k) ? data.get(k)! : null)
      if (prop === 'setItem') return (k: string, v: string) => { data.set(k, String(v)) }
      if (prop === 'removeItem') return (k: string) => { data.delete(k) }
      if (prop === 'clear') return () => { data.clear() }
      if (prop === 'key') return (i: number) => [...data.keys()][i] ?? null
      if (prop === 'length') return data.size
      return data.get(String(prop))
    },
    ownKeys: () => [...data.keys()],
    getOwnPropertyDescriptor(_target, prop) {
      if (typeof prop === 'string' && data.has(prop)) {
        return { enumerable: true, configurable: true, value: data.get(prop) }
      }
      return undefined
    },
  })
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: fake,
  })
  return data
}

afterEach(() => {
  if (originalLocalStorage) {
    Object.defineProperty(globalThis, 'localStorage', originalLocalStorage)
  } else {
    delete (globalThis as Record<string, unknown>).localStorage
  }
})

describe('web storage guards', () => {
  it('handles blocked localStorage without throwing on read, clear, keys, pendingFor, or forgetEverything', () => {
    installThrowingStorage()
    expect(drafts.get('chan|new')).toEqual({ text: '', recipients: [], attachments: [], pending: null })
    expect(() => drafts.clear('chan|new')).not.toThrow()
    expect(() => drafts.set('chan|new', { text: '', recipients: [], attachments: [], pending: null })).not.toThrow()
    expect(drafts.keys('chan|')).toEqual([])
    expect(drafts.pendingFor('chan|')).toEqual({})
    expect(() => actions.clearAll('dm:')).not.toThrow()
    expect(() => forgetEverything()).not.toThrow()
  })

  it('sanitizes malformed or non-object draft JSON instead of returning broken shapes', () => {
    installMemoryStorage({
      'hive.web.draft|bad-array': '[1,2,3]',
      'hive.web.draft|bad-fields': JSON.stringify({
        text: 42,
        recipients: 'not-an-array',
        attachments: [{ nope: true }, { name: 'ok.png', url: 'https://example/ok.png', sha256: 'a', size: 1, type: 'image/png' }],
        pending: 'corrupt',
      }),
    })
    expect(drafts.get('bad-array')).toEqual({ text: '', recipients: [], attachments: [], pending: null })
    expect(drafts.get('bad-fields')).toEqual({
      text: '',
      recipients: [],
      attachments: [{ name: 'ok.png', url: 'https://example/ok.png', sha256: 'a', size: 1, type: 'image/png' }],
      pending: null,
    })
  })

  it('keeps usable attachments when another saved attachment is incomplete', () => {
    const photo = { name: 'pic.png', url: 'https://example/pic.png', sha256: 'a'.repeat(64), size: 2, type: 'image/png' }
    installMemoryStorage({
      'hive.web.draft|partial': JSON.stringify({
        text: 'Hello',
        attachments: [
          { name: 'broken', url: 'https://example/broken' },
          { ...photo, type: 42 },
          { ...photo, sha256: null },
          { ...photo, size: -1 },
          photo,
        ],
      }),
    })
    const draft = drafts.get('partial')
    expect(compose(draft.text, draft.attachments)).toBe('Hello\n\n![pic.png](https://example/pic.png)')
    expect(draft.attachments.map(imeta)).toEqual([imeta(photo)])
  })
})

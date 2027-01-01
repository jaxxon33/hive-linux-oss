import { describe, expect, it } from 'vitest'
import {
  SETUP_PENDING_PREFIX,
  canLeaveSettings,
  isSetupGated,
  readSetupPending,
  setupPendingFromStatus,
  writeSetupPending,
  type StorageLike,
} from './setup-gate'

function memoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  }
}

describe('setup-gate persistence', () => {
  it('stores and clears pending setup independently per server', () => {
    const storage = memoryStorage()
    const a = 'https://unclaimed.example'
    const b = 'https://claimed.example'

    expect(readSetupPending(storage, a)).toBe(false)
    writeSetupPending(storage, a, true)
    expect(storage.data.get(SETUP_PENDING_PREFIX + a)).toBe('1')
    expect(readSetupPending(storage, a)).toBe(true)
    expect(readSetupPending(storage, b)).toBe(false)

    writeSetupPending(storage, a, false)
    expect(storage.data.has(SETUP_PENDING_PREFIX + a)).toBe(false)
    expect(readSetupPending(storage, a)).toBe(false)
  })

  it('ignores empty or null server addresses', () => {
    const storage = memoryStorage()
    writeSetupPending(storage, '', true)
    writeSetupPending(storage, null, true)
    expect(storage.data.size).toBe(0)
    expect(readSetupPending(storage, '')).toBe(false)
    expect(readSetupPending(storage, null)).toBe(false)
  })

  it('tolerates blocked or throwing storage without crashing', () => {
    const broken: StorageLike = {
      getItem: () => { throw new Error('blocked') },
      setItem: () => { throw new Error('quota') },
      removeItem: () => { throw new Error('blocked') },
    }
    expect(() => writeSetupPending(broken, 'https://hive.example', true)).not.toThrow()
    expect(() => writeSetupPending(broken, 'https://hive.example', false)).not.toThrow()
    expect(readSetupPending(broken, 'https://hive.example')).toBe(false)
    expect(readSetupPending(null, 'https://hive.example')).toBe(false)
  })
})

describe('setupPendingFromStatus', () => {
  it('returns true for unclaimed servers and false for claimed servers', () => {
    expect(setupPendingFromStatus({ claimed: false })).toBe(true)
    expect(setupPendingFromStatus({ claimed: true })).toBe(false)
  })

  it('returns null when claimed is missing or non-boolean (older servers)', () => {
    expect(setupPendingFromStatus(null)).toBeNull()
    expect(setupPendingFromStatus(undefined)).toBeNull()
    expect(setupPendingFromStatus({})).toBeNull()
    expect(setupPendingFromStatus({ claimed: 'no' })).toBeNull()
  })
})

describe('gate predicates', () => {
  it('blocks leaving Settings until a server is configured and claimed', () => {
    expect(isSetupGated(false, false)).toBe(true)
    expect(isSetupGated(false, true)).toBe(true)
    expect(isSetupGated(true, true)).toBe(true)
    expect(isSetupGated(true, false)).toBe(false)

    expect(canLeaveSettings(false, false)).toBe(false)
    expect(canLeaveSettings(false, true)).toBe(false)
    expect(canLeaveSettings(true, true)).toBe(false)
    expect(canLeaveSettings(true, false)).toBe(true)
  })
})

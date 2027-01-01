import { describe, expect, it } from 'vitest'
import { formatUpdatedAt, isRecent, parse, relative } from './dates'

const NOW = Date.parse('2027-01-01T12:00:00Z')

describe('dates', () => {
  it('parses valid ISO timestamps and rejects empty or invalid values', () => {
    expect(parse('2027-01-01T12:00:00Z')).toBe(NOW)
    expect(parse('2027-01-01T22:00:00+10:00')).toBe(NOW)
    expect(parse(null)).toBeNull()
    expect(parse(undefined)).toBeNull()
    expect(parse('')).toBeNull()
    expect(parse('not-a-date')).toBeNull()
  })

  it('formats relative timestamps across seconds, minutes, hours, and days', () => {
    expect(relative('2027-01-01T11:59:30Z', NOW)).toBe('just now')
    expect(relative('2027-01-01T12:02:00Z', NOW)).toBe('just now')
    expect(relative('2027-01-01T11:55:00Z', NOW)).toBe('5m ago')
    expect(relative('2027-01-01T09:00:00Z', NOW)).toBe('3h ago')
    expect(relative('2026-12-30T12:00:00Z', NOW)).toBe('2d ago')
    expect(relative('not-a-date', NOW)).toBe('')
  })

  it('formats optional canvas updatedAt timestamps relatively and falls back cleanly', () => {
    expect(formatUpdatedAt('2027-01-01T11:55:00Z', NOW)).toBe('5m ago')
    expect(formatUpdatedAt('2027-01-01T11:59:45.123Z', NOW)).toBe('just now')
    expect(formatUpdatedAt('2027-01-01T07:00:00Z', NOW)).toBe('5h ago')
    expect(formatUpdatedAt('2026-12-29T12:00:00Z', NOW)).toBe('3d ago')
    expect(formatUpdatedAt('  2027-01-01T11:45:00Z  ', NOW)).toBe('15m ago')
    expect(formatUpdatedAt('yesterday', NOW)).toBe('yesterday')
    expect(formatUpdatedAt(null, NOW)).toBeNull()
    expect(formatUpdatedAt(undefined, NOW)).toBeNull()
    expect(formatUpdatedAt('', NOW)).toBeNull()
    expect(formatUpdatedAt('   ', NOW)).toBeNull()
  })

  it('classifies recent timestamps within the 48h window', () => {
    expect(isRecent('2027-01-01T00:00:00Z', 48, NOW)).toBe(true)
    expect(isRecent('2026-12-29T12:00:00Z', 48, NOW)).toBe(false)
    expect(isRecent('bad', 48, NOW)).toBe(false)
  })
})

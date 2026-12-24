import { describe, expect, it } from 'vitest'
import { sharedText, withShared } from './shared-text'

describe('shared text', () => {
  it('keeps the link as it was and adds a missing title', () => {
    expect(sharedText(' https://example.com/a?b=1#c ', null)).toBe('https://example.com/a?b=1#c')
    expect(sharedText('https://example.com', 'A page')).toBe('A page\n\nhttps://example.com')
    expect(sharedText('A page https://example.com', 'A page')).toBe('A page https://example.com')
  })
  it('goes below a draft, once', () => {
    expect(withShared(' ', 'link')).toBe('link')
    expect(withShared('note ', 'link')).toBe('note\n\nlink')
    expect(withShared('note\n\nlink', 'link')).toBe('note\n\nlink')
  })
})

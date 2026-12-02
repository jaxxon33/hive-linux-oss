import { describe, expect, it } from 'vitest'
import { pastedFiles } from './paste'

// A DataTransfer carries only the .files list the handler reads; the rest is irrelevant.
const transfer = (files: File[]) => ({ files } as unknown as DataTransfer)
const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
const png = (name: string, type = 'image/png') => new File([pngBytes], name, { type })

describe('pastedFiles', () => {
  it('attaches a pasted image file so it flows into the upload path', () => {
    const out = pastedFiles(transfer([png('shot.png')]))
    expect(out).toHaveLength(1)
    expect(out[0].name).toBe('shot.png')
    expect(out[0].type).toBe('image/png')
  })

  it('gives a default name and image type to an unnamed clipboard image', () => {
    const out = pastedFiles(transfer([png('')]))
    expect(out[0].name).toBe('pasted-image.png')
    expect(out[0].type).toBe('image/png')
  })

  it('returns nothing for a text-only paste so the default text edit is not blocked', () => {
    // The web engine gives text pastes an empty files list; we must not intercept them.
    expect(pastedFiles(transfer([]))).toEqual([])
  })

  it('returns nothing when there is no clipboard data', () => {
    expect(pastedFiles(null)).toEqual([])
  })
})

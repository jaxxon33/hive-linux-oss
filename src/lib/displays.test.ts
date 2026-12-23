import { describe, expect, it } from 'vitest'
import { cleanCode, displayAccess, tvItems } from './displays'
import { inlineSegments } from './text'

describe('displays', () => {
  it('lists pictures, videos and links once, and leaves out what is already listed', () => {
    const shot = 'https://relay.example/media/a.png'
    const drive = 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/view'
    const text = `See [the board](https://status.example/wall), https://www.example.com/page/ and again https://status.example/wall ${shot} ${drive}`
    expect(tvItems([shot], [drive], inlineSegments(text))).toEqual([
      { kind: 'image', url: shot, label: 'Picture' },
      { kind: 'video', url: drive, label: 'Drive video' },
      { kind: 'link', url: 'https://status.example/wall', label: 'the board' },
      { kind: 'link', url: 'https://www.example.com/page/', label: 'example.com/page' },
    ])
    expect(tvItems([], [], inlineSegments('nothing to show'))).toEqual([])
  })

  it('tells an old server from a device that is not allowed', () => {
    expect(displayAccess({ status: 200, body: { displays: [], addUrl: '' } })).toBe('ready')
    expect(displayAccess({ status: 404, body: {} })).toBe('none')
    expect(displayAccess({ status: 403, body: { error: 'no' } })).toBe('locked')
    expect(displayAccess({ status: 502, body: {} })).toBeNull()
  })

  it('reads a code as people type it', () => {
    expect(cleanCode(' abcd-efgh ')).toBe('ABCDEFGH')
    expect(cleanCode('abc')).toBeNull()
  })
})

import { describe, expect, it, vi } from 'vitest'
import { allowThisDevice, cleanCode, displayAccess, tvItems } from './displays'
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

  it('allows this device to use TVs when paired with an id', async () => {
    const setDisplays = vi.fn(async () => {})
    const msg = await allowThisDevice(async () => ({ id: ' dev-42 ' }), setDisplays)
    expect(msg).toBe('This device can use your TVs.')
    expect(setDisplays).toHaveBeenCalledWith('dev-42', true)
  })

  it('refuses to allow TVs when this device is not connected', async () => {
    const setDisplays = vi.fn(async () => {})
    for (const status of [{}, { id: null }, { id: '   ' }]) {
      await expect(allowThisDevice(async () => status, setDisplays))
        .rejects.toThrow('Connect this device in Settings first.')
    }
    expect(setDisplays).not.toHaveBeenCalled()
  })

  it('surfaces server failures from setDisplays', async () => {
    await expect(allowThisDevice(
      async () => ({ id: 'dev-42' }),
      async () => { throw new Error('Signing key required.') },
    )).rejects.toThrow('Signing key required.')
  })
})

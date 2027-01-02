import { render } from 'svelte/server'
import { describe, expect, it, vi } from 'vitest'

const mockHive = vi.hoisted(() => ({
  displayAccess: 'locked' as 'none' | 'locked' | 'ready',
  displays: null as { displays: Array<{ id: string; name: string; canPower: boolean; canEdit: boolean; state: string; detail: string; showing: null }>; addUrl: string } | null,
  signing: { saved: true, pubkey: null as string | null },
  back: vi.fn(),
  refreshDisplays: vi.fn(async () => {}),
}))

vi.mock('../lib/store.svelte', () => ({ hive: mockHive }))

import Displays from './Displays.svelte'

describe('Displays locked screen', () => {
  it('offers one-tap Allow on this device when locked with a signing key', () => {
    mockHive.displayAccess = 'locked'
    mockHive.signing = { saved: true, pubkey: 'a'.repeat(64) }
    mockHive.displays = null
    const html = render(Displays).body
    expect(html).toContain("This device isn't allowed to use TVs yet.")
    expect(html).toContain('data-testid="tv-allow"')
    expect(html).toContain('Allow on this device')
    expect(html).not.toContain('On a device with your signing key')
  })

  it('shows manual signing-device instructions when locked without a signing key', () => {
    mockHive.displayAccess = 'locked'
    mockHive.signing = { saved: false, pubkey: null }
    mockHive.displays = null
    const html = render(Displays).body
    expect(html).toContain("This device isn't allowed to use TVs yet.")
    expect(html).toContain('On a device with your signing key, open Settings, Paired devices')
    expect(html).not.toContain('data-testid="tv-allow"')
  })

  it('shows the displays list instead of the locked prompt when allowed', () => {
    mockHive.displayAccess = 'ready'
    mockHive.signing = { saved: true, pubkey: 'a'.repeat(64) }
    mockHive.displays = {
      addUrl: 'https://hive.example/tv',
      displays: [{ id: 'tv-1', name: 'Lounge TV', canPower: true, canEdit: false, state: 'ready', detail: 'Ready', showing: null }],
    }
    const html = render(Displays).body
    expect(html).toContain('Lounge TV')
    expect(html).not.toContain('data-testid="tv-allow"')
  })
})

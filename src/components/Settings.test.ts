import { render } from 'svelte/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hive } from '../lib/store.svelte'
import Settings from './Settings.svelte'

beforeEach(() => {
  const kept = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  })
  hive.server = 'https://hive.example'
  hive.device = { paired: false }
  hive.signing = { saved: false, pubkey: null }
  hive.path = [{ name: 'settings' }]
  hive.cancelPairing()
})

afterEach(() => {
  hive.stop()
  vi.unstubAllGlobals()
})

describe('Settings pairing display', () => {
  it('renders the active pairing code again after leaving Settings and returning', () => {
    hive.pairing = { userCode: 'ABCD1234', deviceCode: 'dev-1', expiresAt: '2099-01-01T00:00:00Z' }
    const first = render(Settings).body
    expect(first).toContain('ABCD-1234')
    expect(first).toContain('Waiting for approval…')
    expect(first).not.toContain('>Connect to Buzz<')

    // Leave Settings and come back: Settings remounts against the same store state.
    hive.back()
    expect(hive.route.name).toBe('home')
    hive.go({ name: 'settings' })
    const second = render(Settings).body
    expect(second).toContain('ABCD-1234')
    expect(second).toContain('Waiting for approval…')
    expect(second).not.toContain('>Connect to Buzz<')
  })

  it('shows paired status once approval completes away from Settings', () => {
    hive.pairing = null
    hive.device = { paired: true, scope: 'triage', label: 'Phone' }
    const html = render(Settings).body
    expect(html).toContain('Paired as Phone: view + settle/snooze.')
    expect(html).toContain('Disconnect from Buzz on this device')
    expect(html).not.toContain('pair-code')
  })

  it('shows a pairing error and Connect to Buzz after expiry away from Settings', () => {
    hive.pairing = null
    hive.pairingError = 'The code expired. Try again.'
    const html = render(Settings).body
    expect(html).toContain('The code expired. Try again.')
    expect(html).toContain('Connect to Buzz')
  })

  it('disables Connect to Buzz while a pairing start request is in flight', () => {
    hive.pairingStarting = true
    const html = render(Settings).body
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Connect to Buzz<\/button>/)
  })
})

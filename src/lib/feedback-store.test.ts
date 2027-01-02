import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HAPTICS_ENABLED_KEY, SOUNDS_ENABLED_KEY, type TrackedThread } from './feedback-policy'
import { feedback } from './feedback.svelte'

function makeStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  }
}

describe('feedback.svelte store', () => {
  let storage: ReturnType<typeof makeStorage>
  let docHidden = false

  beforeEach(() => {
    storage = makeStorage()
    docHidden = false
    vi.stubGlobal('localStorage', storage)
    vi.stubGlobal('document', {
      get hidden() {
        return docHidden
      },
    })
    delete (globalThis as Record<string, unknown>).__hiveFeedback
    feedback.setVoiceActive(false)
    feedback.disarmIncoming()
    feedback.soundsEnabled = true
    feedback.hapticsEnabled = true
  })

  afterEach(() => {
    delete (globalThis as Record<string, unknown>).__hiveFeedback
    feedback.setVoiceActive(false)
    feedback.disarmIncoming()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('persists sound and haptic preferences and previews on off-to-on toggle via Android bridge', () => {
    const bridge = {
      playSound: vi.fn(),
      playHaptic: vi.fn(),
      setSoundsEnabled: vi.fn(),
      hasVibrator: vi.fn(() => true),
    }
    ;(globalThis as Record<string, unknown>).__hiveFeedback = bridge

    expect(feedback.supportsHaptics).toBe(true)

    feedback.soundsEnabled = false
    expect(storage.getItem(SOUNDS_ENABLED_KEY)).toBe('false')
    expect(bridge.setSoundsEnabled).toHaveBeenLastCalledWith(false)
    expect(bridge.playSound).not.toHaveBeenCalled()

    feedback.soundsEnabled = true
    expect(storage.getItem(SOUNDS_ENABLED_KEY)).toBe('true')
    expect(bridge.setSoundsEnabled).toHaveBeenLastCalledWith(true)
    expect(bridge.playSound).toHaveBeenCalledWith('settled')

    feedback.hapticsEnabled = false
    expect(storage.getItem(HAPTICS_ENABLED_KEY)).toBe('false')
    expect(bridge.playHaptic).not.toHaveBeenCalled()

    feedback.hapticsEnabled = true
    expect(storage.getItem(HAPTICS_ENABLED_KEY)).toBe('true')
    expect(bridge.playHaptic).toHaveBeenCalledWith('selection')

    bridge.hasVibrator.mockReturnValue(false)
    expect(feedback.supportsHaptics).toBe(false)
    bridge.playHaptic.mockClear()
    feedback.previewHaptic()
    expect(bridge.playHaptic).not.toHaveBeenCalled()

    feedback.syncNative()
    expect(bridge.setSoundsEnabled).toHaveBeenCalledTimes(3)
  })

  it('falls back to Web Audio (including suspended resume) and navigator.vibrate patterns', async () => {
    const start = vi.fn()
    const connect = vi.fn()
    const copyToChannel = vi.fn()
    const resume = vi.fn(async () => {})
    const createBuffer = vi.fn(() => ({ copyToChannel }))
    const createBufferSource = vi.fn(() => ({ buffer: null, connect, start }))
    const vibrate = vi.fn(() => true)

    let state: 'running' | 'suspended' = 'suspended'
    class FakeAudioContext {
      destination = { name: 'dest' }
      get state() {
        return state
      }
      resume = resume
      createBuffer = createBuffer
      createBufferSource = createBufferSource
    }

    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.stubGlobal('navigator', { vibrate, userAgent: 'Mozilla/5.0 (Linux; Android 15)' })

    expect(feedback.supportsHaptics).toBe(true)

    feedback.play('sent')
    expect(vibrate).toHaveBeenCalledWith([16, 45, 22])
    expect(resume).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    expect(createBuffer).toHaveBeenCalledTimes(1)
    expect(start).toHaveBeenCalledTimes(1)

    // Subsequent cues use running AudioContext and exercise distinct vibration patterns.
    state = 'running'
    feedback.play('undo')
    expect(vibrate).toHaveBeenLastCalledWith(14)
    feedback.play('needsYou')
    expect(vibrate).toHaveBeenLastCalledWith(20)
    feedback.play('failed')
    expect(vibrate).toHaveBeenLastCalledWith([24, 50, 32])
    feedback.play('choiceTap')
    expect(vibrate).toHaveBeenLastCalledWith(10)
  })

  it('suppresses cues while voice is active and observes incoming triage updates', () => {
    const bridge = {
      playSound: vi.fn(),
      playHaptic: vi.fn(),
      hasVibrator: vi.fn(() => true),
    }
    ;(globalThis as Record<string, unknown>).__hiveFeedback = bridge

    feedback.setVoiceActive(true)
    feedback.play('sent')
    expect(bridge.playSound).not.toHaveBeenCalled()
    expect(bridge.playHaptic).not.toHaveBeenCalled()

    feedback.setVoiceActive(false)
    const root1 = '1'.repeat(64)
    const initial: TrackedThread[] = [
      { rootId: root1, status: 'in_flight', lastId: 'a'.repeat(64), reportKind: null },
    ]
    // First observation arms baseline without playing a sound.
    feedback.observeTriage(initial, null)
    expect(bridge.playSound).not.toHaveBeenCalled()

    // Local send suppresses chime for our own eventId.
    feedback.noteLocalSend(root1, 'b'.repeat(64))
    feedback.observeTriage(
      [{ rootId: root1, status: 'in_flight', lastId: 'b'.repeat(64), reportKind: null }],
      root1,
    )
    expect(bridge.playSound).not.toHaveBeenCalled()

    // New needs_you event from an agent fires the needsYou cue.
    feedback.observeTriage(
      [{ rootId: root1, status: 'needs_you', lastId: 'c'.repeat(64), reportKind: 'question' }],
      null,
    )
    expect(bridge.playSound).toHaveBeenCalledWith('needsYou')
    expect(bridge.playHaptic).toHaveBeenCalledWith('impactMedium')
  })
})

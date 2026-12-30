import { describe, expect, it } from 'vitest'
import {
  ALL_FEEDBACK_CUES,
  DEFAULT_HAPTICS_ENABLED,
  DEFAULT_SOUNDS_ENABLED,
  HAPTICS_ENABLED_KEY,
  IncomingFeedbackTracker,
  SOUNDS_ENABLED_KEY,
  cueHasSound,
  cueHapticKind,
  evaluateFeedbackGate,
  isIncomingCue,
  loadFeedbackPreferences,
  saveFeedbackPreference,
  type StorageLike,
  type TrackedThread,
} from './feedback-policy'
import { MAX_AMPLITUDE, SAMPLE_RATE, cueRecipe, renderCueSamples } from './tone-synth'

function memoryStorage(initial: Record<string, string> = {}): StorageLike {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value)
    },
  }
}

function thread(
  rootId: string,
  lastId: string,
  status: TrackedThread['status'] = 'needs_you',
  reportKind: TrackedThread['reportKind'] = null,
): TrackedThread {
  return { rootId, lastId, status, reportKind }
}

describe('tone-synth', () => {
  it('renders bounded, smooth PCM samples for every audible cue and null for haptic-only cues', () => {
    for (const cue of ALL_FEEDBACK_CUES) {
      const recipe = cueRecipe(cue)
      const samples = renderCueSamples(cue, SAMPLE_RATE)
      if (!cueHasSound(cue)) {
        expect(recipe).toBeNull()
        expect(samples).toBeNull()
        continue
      }
      expect(recipe).not.toBeNull()
      expect(samples).not.toBeNull()
      const pcm = samples!
      expect(pcm.length).toBeGreaterThan(1000)

      let peak = 0
      for (let i = 0; i < pcm.length; i++) {
        const s = pcm[i]
        expect(Number.isFinite(s)).toBe(true)
        const abs = Math.abs(s)
        if (abs > peak) peak = abs
      }
      expect(peak).toBeGreaterThan(0.05)
      expect(peak).toBeLessThanOrEqual(MAX_AMPLITUDE + 1e-6)
      // Smooth attack/release prevents audible clicks at buffer edges.
      expect(Math.abs(pcm[0])).toBeLessThan(0.01)
      expect(Math.abs(pcm[pcm.length - 1])).toBeLessThan(0.02)
    }
  })
})

describe('feedback-policy preferences and gate', () => {
  it('defaults to sounds and haptics enabled and round-trips through storage', () => {
    const store = memoryStorage()
    expect(loadFeedbackPreferences(store)).toEqual({
      soundsEnabled: DEFAULT_SOUNDS_ENABLED,
      hapticsEnabled: DEFAULT_HAPTICS_ENABLED,
    })

    saveFeedbackPreference(store, SOUNDS_ENABLED_KEY, false)
    saveFeedbackPreference(store, HAPTICS_ENABLED_KEY, false)
    expect(loadFeedbackPreferences(store)).toEqual({
      soundsEnabled: false,
      hapticsEnabled: false,
    })

    saveFeedbackPreference(store, SOUNDS_ENABLED_KEY, true)
    expect(loadFeedbackPreferences(store)).toEqual({
      soundsEnabled: true,
      hapticsEnabled: false,
    })
  })

  it('falls back cleanly when storage throws', () => {
    const broken: StorageLike = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
    }
    expect(() => saveFeedbackPreference(broken, SOUNDS_ENABLED_KEY, false)).not.toThrow()
    expect(loadFeedbackPreferences(broken)).toEqual({
      soundsEnabled: true,
      hapticsEnabled: true,
    })
  })

  it('mutes incoming cues while backgrounded and keeps done updates non-buzzing', () => {
    expect(isIncomingCue('replyInThread')).toBe(true)
    expect(isIncomingCue('needsYou')).toBe(true)
    expect(isIncomingCue('done')).toBe(true)
    expect(isIncomingCue('sent')).toBe(false)

    expect(
      evaluateFeedbackGate({
        cue: 'needsYou',
        soundsEnabled: true,
        hapticsEnabled: true,
        isForeground: false,
        supportsHaptics: true,
      }),
    ).toEqual({ playSound: false, haptic: null })

    expect(
      evaluateFeedbackGate({
        cue: 'done',
        soundsEnabled: true,
        hapticsEnabled: true,
        isForeground: true,
        supportsHaptics: true,
      }),
    ).toEqual({ playSound: true, haptic: null })
    expect(cueHapticKind('done')).toBeNull()
  })

  it('keeps everything but the listening buzz quiet while Hive uses voice', () => {
    const cues = ['sent', 'needsYou', 'voiceStart', 'voiceStop'] as const
    const gate = (isVoiceActive: boolean) => cues.map((cue) => evaluateFeedbackGate({
      cue, soundsEnabled: true, hapticsEnabled: true, isForeground: true, supportsHaptics: true, isVoiceActive,
    })).map(({ playSound, haptic }) => `${playSound} ${haptic}`)
    expect(gate(true)).toEqual(['false null', 'false null', 'false impactLight', 'false selection'])
    expect(gate(false)).toEqual(['true success', 'true impactMedium', 'false impactLight', 'false selection'])
  })

  it('separates sounds, haptics, and haptic-only cues cleanly', () => {
    expect(
      evaluateFeedbackGate({
        cue: 'swipeThreshold',
        soundsEnabled: true,
        hapticsEnabled: true,
        isForeground: true,
        supportsHaptics: true,
      }),
    ).toEqual({ playSound: false, haptic: 'selection' })

    expect(
      evaluateFeedbackGate({
        cue: 'choiceTap',
        soundsEnabled: true,
        hapticsEnabled: true,
        isForeground: true,
        supportsHaptics: false,
      }),
    ).toEqual({ playSound: false, haptic: null })

    expect(
      evaluateFeedbackGate({
        cue: 'sent',
        soundsEnabled: false,
        hapticsEnabled: true,
        isForeground: true,
        supportsHaptics: true,
      }),
    ).toEqual({ playSound: false, haptic: 'success' })

    expect(
      evaluateFeedbackGate({
        cue: 'failed',
        soundsEnabled: true,
        hapticsEnabled: false,
        isForeground: true,
        supportsHaptics: true,
      }),
    ).toEqual({ playSound: true, haptic: null })
  })
})

describe('IncomingFeedbackTracker', () => {
  it('seeds silently on first sync and after disarming', () => {
    const tracker = new IncomingFeedbackTracker(1500)
    const initial = [thread('r1', 'm1', 'needs_you', 'question')]
    expect(tracker.consume(initial, { viewingRootId: null, now: 1000 })).toBeNull()
    expect(tracker.consume(initial, { viewingRootId: null, now: 3000 })).toBeNull()

    tracker.disarm()
    const afterWake = [
      thread('r1', 'm2', 'needs_you', 'question'),
      thread('r2', 'm9', 'needs_you', 'done'),
    ]
    expect(tracker.consume(afterWake, { viewingRootId: 'r1', now: 10_000 })).toBeNull()
    expect(
      tracker.consume([thread('r1', 'm3', 'needs_you', 'question')], { viewingRootId: 'r1', now: 12_000 }),
    ).toBe('replyInThread')
  })

  it('prioritizes replyInThread > needsYou > done and rate-limits bursts', () => {
    const tracker = new IncomingFeedbackTracker(1500)
    tracker.consume(
      [
        thread('r1', 'm1', 'in_flight', null),
        thread('r2', 'm2', 'in_flight', null),
        thread('r3', 'm3', 'in_flight', null),
      ],
      { viewingRootId: 'r1', now: 1000 },
    )

    // Simultaneous done + needsYou + replyInThread picks replyInThread.
    expect(
      tracker.consume(
        [
          thread('r1', 'm1b', 'in_flight', null),
          thread('r2', 'm2b', 'needs_you', 'question'),
          thread('r3', 'm3b', 'needs_you', 'done'),
        ],
        { viewingRootId: 'r1', now: 3000 },
      ),
    ).toBe('replyInThread')

    // Burst within 1500ms cooldown is suppressed.
    expect(
      tracker.consume(
        [
          thread('r1', 'm1b', 'in_flight', null),
          thread('r2', 'm2c', 'needs_you', 'review'),
          thread('r3', 'm3b', 'needs_you', 'done'),
        ],
        { viewingRootId: null, now: 4000 },
      ),
    ).toBeNull()

    // After cooldown, needsYou beats done.
    expect(
      tracker.consume(
        [
          thread('r1', 'm1b', 'in_flight', null),
          thread('r2', 'm2d', 'needs_you', 'review'),
          thread('r3', 'm3c', 'needs_you', 'done'),
        ],
        { viewingRootId: null, now: 5000 },
      ),
    ).toBe('needsYou')

    // Pure done update chimes with 'done'.
    expect(
      tracker.consume(
        [
          thread('r1', 'm1b', 'in_flight', null),
          thread('r2', 'm2d', 'needs_you', 'review'),
          thread('r3', 'm3d', 'needs_you', 'done'),
        ],
        { viewingRootId: null, now: 7000 },
      ),
    ).toBe('done')
  })

  it('suppresses echoes of locally sent messages', () => {
    const tracker = new IncomingFeedbackTracker(1500, 30_000)
    tracker.consume([thread('r1', 'm1', 'needs_you', 'question')], { viewingRootId: 'r1', now: 1000 })

    tracker.noteLocalSend('r1', 'ev-local', 2000)
    expect(
      tracker.consume([thread('r1', 'ev-local', 'in_flight', null)], { viewingRootId: 'r1', now: 2500 }),
    ).toBeNull()

    // A genuine reply after the local echo chimes normally.
    expect(
      tracker.consume([thread('r1', 'ev-agent', 'needs_you', 'done')], { viewingRootId: 'r1', now: 5000 }),
    ).toBe('replyInThread')

    // Root-only local send suppression (e.g. routine card approval without an explicit eventId).
    tracker.noteLocalSend('r1', null, 6000)
    expect(
      tracker.consume([thread('r1', 'ev-local-2', 'in_flight', null)], { viewingRootId: 'r1', now: 6500 }),
    ).toBeNull()
  })
})

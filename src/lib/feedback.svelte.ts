import {
  HAPTICS_ENABLED_KEY,
  IncomingFeedbackTracker,
  SOUNDS_ENABLED_KEY,
  evaluateFeedbackGate,
  loadFeedbackPreferences,
  saveFeedbackPreference,
  type FeedbackCue,
  type FeedbackHapticKind,
  type TrackedThread,
} from './feedback-policy'
import { SAMPLE_RATE, renderCueSamples } from './tone-synth'

interface AndroidFeedbackBridge {
  playSound(cue: string): void
  playHaptic(kind: string): void
  setSoundsEnabled?(enabled: boolean): void
  hasVibrator?(): boolean
}

function androidBridge(): AndroidFeedbackBridge | null {
  const g = globalThis as unknown as { __hiveFeedback?: AndroidFeedbackBridge }
  return g.__hiveFeedback ?? null
}

function detectSupportsHaptics(): boolean {
  const bridge = androidBridge()
  if (bridge) {
    try {
      return typeof bridge.hasVibrator === 'function' ? Boolean(bridge.hasVibrator()) : true
    } catch {
      return true
    }
  }
  const hasVibrate = typeof globalThis.navigator?.vibrate === 'function'
  if (!hasVibrate) return false
  const coarsePointer = typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(pointer: coarse)').matches
  const androidUA = typeof globalThis.navigator?.userAgent === 'string' && /Android/i.test(globalThis.navigator.userAgent)
  return coarsePointer || androidUA
}

function vibrationPattern(kind: FeedbackHapticKind): number | number[] {
  switch (kind) {
    case 'selection':
      return 10
    case 'impactLight':
      return 14
    case 'impactMedium':
      return 20
    case 'success':
      return [16, 45, 22]
    case 'error':
      return [24, 50, 32]
  }
}

type AudioContextCtor = typeof AudioContext

function audioContextCtor(): AudioContextCtor | null {
  const g = globalThis as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor }
  return g.AudioContext ?? g.webkitAudioContext ?? null
}

let audioCtx: AudioContext | null = null
const bufferCache = new Map<FeedbackCue, AudioBuffer>()

function ensureAudioContext(): AudioContext | null {
  if (audioCtx) return audioCtx
  const Ctor = audioContextCtor()
  if (!Ctor) return null
  try {
    audioCtx = new Ctor()
    return audioCtx
  } catch {
    return null
  }
}

function unlockAudioOnGesture() {
  if (typeof globalThis.addEventListener !== 'function') return
  const unlock = () => {
    if (androidBridge()) return
    const ctx = ensureAudioContext()
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => {})
    }
  }
  globalThis.addEventListener('pointerdown', unlock, { passive: true, once: true })
  globalThis.addEventListener('keydown', unlock, { passive: true, once: true })
}

function playWebAudioTone(cue: FeedbackCue) {
  const ctx = ensureAudioContext()
  if (!ctx) return
  let buffer = bufferCache.get(cue)
  if (!buffer) {
    const samples = renderCueSamples(cue, SAMPLE_RATE)
    if (!samples) return
    try {
      buffer = ctx.createBuffer(1, samples.length, SAMPLE_RATE)
      buffer.copyToChannel(new Float32Array(samples), 0)
      bufferCache.set(cue, buffer)
    } catch {
      return
    }
  }

  const start = () => {
    try {
      const source = ctx.createBufferSource()
      source.buffer = buffer!
      source.connect(ctx.destination)
      source.start()
    } catch {
      // Ignore playback errors in headless or audio-less environments.
    }
  }

  if (ctx.state === 'suspended') {
    void ctx.resume().then(start).catch(() => {})
  } else {
    start()
  }
}

function deliverSound(cue: FeedbackCue) {
  const bridge = androidBridge()
  if (bridge) {
    try {
      bridge.playSound(cue)
    } catch {
      // Fall back quietly if the native bridge is unavailable.
    }
    return
  }
  playWebAudioTone(cue)
}

function deliverHaptic(kind: FeedbackHapticKind) {
  const bridge = androidBridge()
  if (bridge) {
    try {
      bridge.playHaptic(kind)
    } catch {
      // Ignore if vibration is restricted by the OS.
    }
    return
  }
  try {
    globalThis.navigator?.vibrate?.(vibrationPattern(kind))
  } catch {
    // Ignore unsupported vibration calls.
  }
}

const initial = loadFeedbackPreferences(globalThis.localStorage)
let soundsEnabled = $state(initial.soundsEnabled)
let hapticsEnabled = $state(initial.hapticsEnabled)
let voiceActive = false
const incomingTracker = new IncomingFeedbackTracker()

function syncAndroidBridge() {
  try {
    androidBridge()?.setSoundsEnabled?.(soundsEnabled)
  } catch {
    // Ignore bridge sync failures.
  }
}

unlockAudioOnGesture()
syncAndroidBridge()

export const feedback = {
  get soundsEnabled() {
    return soundsEnabled
  },
  set soundsEnabled(value: boolean) {
    const wasOff = !soundsEnabled
    soundsEnabled = value
    saveFeedbackPreference(globalThis.localStorage, SOUNDS_ENABLED_KEY, value)
    syncAndroidBridge()
    if (value && wasOff) this.previewSound()
  },

  get hapticsEnabled() {
    return hapticsEnabled
  },
  set hapticsEnabled(value: boolean) {
    const wasOff = !hapticsEnabled
    hapticsEnabled = value
    saveFeedbackPreference(globalThis.localStorage, HAPTICS_ENABLED_KEY, value)
    if (value && wasOff) this.previewHaptic()
  },

  get supportsHaptics() {
    return detectSupportsHaptics()
  },

  syncNative() {
    syncAndroidBridge()
  },

  previewSound() {
    deliverSound('settled')
  },

  previewHaptic() {
    if (!this.supportsHaptics) return
    deliverHaptic('selection')
  },

  /** While Hive listens or reads aloud, its other sounds and buzzes stay out of the way. */
  setVoiceActive(active: boolean) {
    voiceActive = active
  },

  play(cue: FeedbackCue) {
    const isForeground = typeof document === 'undefined' ? true : !document.hidden
    const decision = evaluateFeedbackGate({
      cue,
      soundsEnabled,
      hapticsEnabled,
      isForeground,
      supportsHaptics: this.supportsHaptics,
      isVoiceActive: voiceActive,
    })
    if (decision.playSound) deliverSound(cue)
    if (decision.haptic) deliverHaptic(decision.haptic)
  },

  noteLocalSend(rootId: string, eventId?: string | null) {
    incomingTracker.noteLocalSend(rootId, eventId)
  },

  disarmIncoming() {
    incomingTracker.disarm()
  },

  observeTriage(threads: readonly TrackedThread[], viewingRootId: string | null) {
    const cue = incomingTracker.consume(threads, { viewingRootId })
    if (cue) this.play(cue)
  },
}

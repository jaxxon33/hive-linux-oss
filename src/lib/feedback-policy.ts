import type { TriageStatus, TriageThread } from './types'

/** User-action and incoming feedback moments across Hive Linux and Android. */
export type FeedbackCue =
  | 'sent'
  | 'settled'
  | 'undo'
  | 'failed'
  | 'swipeThreshold'
  | 'choiceTap'
  | 'replyInThread'
  | 'needsYou'
  | 'done'
  | 'voiceStart'
  | 'voiceStop'

export type FeedbackHapticKind =
  | 'selection'
  | 'impactLight'
  | 'impactMedium'
  | 'success'
  | 'error'

export const ALL_FEEDBACK_CUES: readonly FeedbackCue[] = [
  'sent',
  'settled',
  'undo',
  'failed',
  'swipeThreshold',
  'choiceTap',
  'replyInThread',
  'needsYou',
  'done',
  'voiceStart',
  'voiceStop',
]

export const SOUNDS_ENABLED_KEY = 'hive.feedback.soundsEnabled'
export const HAPTICS_ENABLED_KEY = 'hive.feedback.hapticsEnabled'
export const DEFAULT_SOUNDS_ENABLED = true
export const DEFAULT_HAPTICS_ENABLED = true

export function isIncomingCue(cue: FeedbackCue): boolean {
  return cue === 'replyInThread' || cue === 'needsYou' || cue === 'done'
}

/** Hive started or stopped listening. Felt, not heard: the microphone is on. */
export function isVoiceCue(cue: FeedbackCue): boolean {
  return cue === 'voiceStart' || cue === 'voiceStop'
}

export function cueHasSound(cue: FeedbackCue): boolean {
  return cue !== 'swipeThreshold' && cue !== 'choiceTap' && !isVoiceCue(cue)
}

/** Tactile pattern for devices with a vibration motor; null for sound-only cues. */
export function cueHapticKind(cue: FeedbackCue): FeedbackHapticKind | null {
  switch (cue) {
    case 'sent':
    case 'settled':
      return 'success'
    case 'undo':
    case 'replyInThread':
    case 'voiceStart':
      return 'impactLight'
    case 'failed':
      return 'error'
    case 'swipeThreshold':
    case 'choiceTap':
    case 'voiceStop':
      return 'selection'
    case 'needsYou':
      return 'impactMedium'
    // Routine completion updates chime softly without buzzing the hand.
    case 'done':
      return null
  }
}

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface FeedbackPreferences {
  soundsEnabled: boolean
  hapticsEnabled: boolean
}

function readBool(storage: StorageLike | null | undefined, key: string, fallback: boolean): boolean {
  try {
    const raw = storage?.getItem(key)
    if (raw === 'true') return true
    if (raw === 'false') return false
    return fallback
  } catch {
    return fallback
  }
}

export function loadFeedbackPreferences(storage: StorageLike | null | undefined): FeedbackPreferences {
  return {
    soundsEnabled: readBool(storage, SOUNDS_ENABLED_KEY, DEFAULT_SOUNDS_ENABLED),
    hapticsEnabled: readBool(storage, HAPTICS_ENABLED_KEY, DEFAULT_HAPTICS_ENABLED),
  }
}

export function saveFeedbackPreference(storage: StorageLike | null | undefined, key: string, value: boolean): void {
  try {
    storage?.setItem(key, value ? 'true' : 'false')
  } catch {
    // Private or restricted storage: keep the preference for this session.
  }
}

export interface FeedbackGateInput {
  cue: FeedbackCue
  soundsEnabled: boolean
  hapticsEnabled: boolean
  isForeground: boolean
  supportsHaptics: boolean
  /** Hive is listening or reading aloud: nothing else sounds or buzzes. */
  isVoiceActive?: boolean
}

export interface FeedbackGateDecision {
  playSound: boolean
  haptic: FeedbackHapticKind | null
}

/** Pure policy deciding whether a cue plays a sound, a haptic, both, or neither. */
export function evaluateFeedbackGate(input: FeedbackGateInput): FeedbackGateDecision {
  if (isIncomingCue(input.cue) && !input.isForeground) {
    return { playSound: false, haptic: null }
  }
  if (input.isVoiceActive && !isVoiceCue(input.cue)) return { playSound: false, haptic: null }
  const playSound = cueHasSound(input.cue) && input.soundsEnabled
  const haptic = input.supportsHaptics && input.hapticsEnabled ? cueHapticKind(input.cue) : null
  return { playSound, haptic }
}

export type TrackedThread = Pick<TriageThread, 'rootId' | 'lastId' | 'status' | 'reportKind'>

interface ThreadSnapshot {
  lastId: string
  status: TriageStatus
  reportKind: string | null
}

function cuePriority(cue: FeedbackCue | null): number {
  switch (cue) {
    case 'replyInThread':
      return 3
    case 'needsYou':
      return 2
    case 'done':
      return 1
    default:
      return 0
  }
}

/**
 * Tracks triage snapshots to emit at most one incoming cue per live update,
 * ignoring initial syncs, background wakes, self-sent echoes, and rapid bursts.
 */
export class IncomingFeedbackTracker {
  private armed = false
  private known = new Map<string, ThreadSnapshot>()
  private lastChimeAt: number | null = null
  private localSentEventIds = new Map<string, number>()
  private localSentRoots = new Map<string, number>()

  constructor(
    readonly cooldownMs: number = 1500,
    readonly localSendWindowMs: number = 30_000,
  ) {}

  /** Drop the baseline so the next refresh seeds silently (e.g., wake from hidden or server switch). */
  disarm(): void {
    this.armed = false
    this.known.clear()
  }

  /** Record a send originating from this device so its echo in the next poll never chimes. */
  noteLocalSend(rootId: string, eventId?: string | null, now: number = Date.now()): void {
    this.pruneLocalSends(now)
    if (eventId) {
      this.localSentEventIds.set(eventId, now)
    }
    this.localSentRoots.set(rootId, now)
  }

  /** Compare a live triage refresh against the baseline and return at most one incoming cue. */
  consume(
    threads: readonly TrackedThread[],
    options: { viewingRootId: string | null; now?: number },
  ): FeedbackCue | null {
    const now = options.now ?? Date.now()
    this.pruneLocalSends(now)

    const nextKnown = new Map<string, ThreadSnapshot>()
    for (const thread of threads) {
      nextKnown.set(thread.rootId, {
        lastId: thread.lastId,
        status: thread.status,
        reportKind: thread.reportKind ?? null,
      })
    }

    if (!this.armed) {
      this.known = nextKnown
      this.armed = true
      return null
    }

    let best: FeedbackCue | null = null
    for (const thread of threads) {
      const previous = this.known.get(thread.rootId)
      const isNewMessage = previous === undefined || previous.lastId !== thread.lastId
      if (!isNewMessage) continue

      // Suppress the echo of a message this device just sent.
      if (this.localSentEventIds.delete(thread.lastId)) {
        this.localSentRoots.delete(thread.rootId)
        continue
      }
      if (this.localSentRoots.delete(thread.rootId)) {
        continue
      }

      let candidate: FeedbackCue | null = null
      if (thread.rootId === options.viewingRootId) {
        candidate = 'replyInThread'
      } else if (thread.status === 'needs_you') {
        candidate = thread.reportKind === 'done' ? 'done' : 'needsYou'
      }

      if (candidate && cuePriority(candidate) > cuePriority(best)) {
        best = candidate
      }
    }

    this.known = nextKnown

    if (!best) return null
    if (this.lastChimeAt !== null && now - this.lastChimeAt < this.cooldownMs) {
      return null
    }
    this.lastChimeAt = now
    return best
  }

  private pruneLocalSends(now: number): void {
    for (const [id, at] of this.localSentEventIds) {
      if (now - at > this.localSendWindowMs) this.localSentEventIds.delete(id)
    }
    for (const [root, at] of this.localSentRoots) {
      if (now - at > this.localSendWindowMs) this.localSentRoots.delete(root)
    }
  }
}

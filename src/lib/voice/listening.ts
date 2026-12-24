// When someone has finished speaking (hive-apple VoiceSpeechPolicy.swift).
// Android's recognizer returns words, not intent, so this watches the running
// transcript and says when the phrase is complete or never began.
import type { ListenMode } from './conversation'

/** All in milliseconds. */
export interface ListenPolicy {
  /** Give up when nothing at all is heard for this long. */
  noSpeech: number
  /** The phrase is over when its words have not changed for this long. */
  silence: number
  /** Take what has been heard after this long, even mid-sentence. */
  max: number
}

/** Speak in the composer: listen until Done. */
export const MANUAL: ListenPolicy = { noSpeech: Infinity, silence: Infinity, max: Infinity }

export const listenPolicy = (mode: ListenMode): ListenPolicy =>
  mode === 'dictation' ? { noSpeech: 10_000, silence: 2000, max: 60_000 } : { noSpeech: 8000, silence: 1000, max: 15_000 }

/** Words the recognizer should expect. Without them it can miss a "settle" said on its own. */
export const listenHints = (mode: ListenMode): readonly string[] => HINTS[mode]

const HINTS: Record<ListenMode, readonly string[]> = {
  command: ['next', 'previous', 'repeat', 'open', 'reply', 'settle', 'snooze', 'stop'],
  snoozeChoice: ['1 hour', 'tomorrow', 'Monday'],
  confirm: ['send', 'send it', 'yes', 'cancel'],
  dictation: [],
}

export class Endpointer {
  text = ''
  private changedAt: number | null = null

  constructor(private policy: ListenPolicy, private startedAt: number) {}

  update(text: string, now: number) {
    const words = text.trim()
    if (!words || words === this.text) return
    this.text = words
    this.changedAt = now
  }

  check(now: number): 'waiting' | 'finished' | 'silence' {
    const open = now - this.startedAt
    if (this.changedAt === null) return open >= this.policy.noSpeech ? 'silence' : 'waiting'
    return now - this.changedAt >= this.policy.silence || open >= this.policy.max ? 'finished' : 'waiting'
  }
}

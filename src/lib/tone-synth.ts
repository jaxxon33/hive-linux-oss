import type { FeedbackCue } from './feedback-policy'

/** Matches Hive Apple's in-memory chime recipes so tones sound consistent across devices. */
export const SAMPLE_RATE = 44_100
export const MAX_AMPLITUDE = 0.28

export interface ToneNote {
  start: number
  duration: number
  frequency: number
  amplitude: number
  harmonicMix: number
}

export function cueRecipe(cue: FeedbackCue): readonly ToneNote[] | null {
  switch (cue) {
    case 'sent':
      // Quick, crisp upward fourth.
      return [
        { start: 0.0, duration: 0.065, frequency: 783.99, amplitude: 0.16, harmonicMix: 0.12 },
        { start: 0.038, duration: 0.095, frequency: 1046.5, amplitude: 0.18, harmonicMix: 0.14 },
      ]
    case 'settled':
      // Calm, resolving fifth.
      return [
        { start: 0.0, duration: 0.08, frequency: 523.25, amplitude: 0.15, harmonicMix: 0.1 },
        { start: 0.048, duration: 0.13, frequency: 783.99, amplitude: 0.16, harmonicMix: 0.1 },
      ]
    case 'undo':
      // Gentle descending step back.
      return [
        { start: 0.0, duration: 0.065, frequency: 783.99, amplitude: 0.15, harmonicMix: 0.1 },
        { start: 0.045, duration: 0.105, frequency: 587.33, amplitude: 0.15, harmonicMix: 0.08 },
      ]
    case 'failed':
      // Low, soft downward double-note; clearly an error without startling.
      return [
        { start: 0.0, duration: 0.085, frequency: 293.66, amplitude: 0.18, harmonicMix: 0.08 },
        { start: 0.065, duration: 0.12, frequency: 246.94, amplitude: 0.18, harmonicMix: 0.06 },
      ]
    case 'replyInThread':
      // Subtle single droplet for a reply in the thread already on screen.
      return [
        { start: 0.0, duration: 0.11, frequency: 880.0, amplitude: 0.15, harmonicMix: 0.1 },
      ]
    case 'done':
      // Soft major-third chime for "done" updates.
      return [
        { start: 0.0, duration: 0.085, frequency: 698.46, amplitude: 0.14, harmonicMix: 0.1 },
        { start: 0.055, duration: 0.145, frequency: 880.0, amplitude: 0.15, harmonicMix: 0.1 },
      ]
    case 'needsYou':
      // Clear, friendly rising fifth for alerts that need attention.
      return [
        { start: 0.0, duration: 0.085, frequency: 659.25, amplitude: 0.16, harmonicMix: 0.14 },
        { start: 0.065, duration: 0.165, frequency: 987.77, amplitude: 0.19, harmonicMix: 0.18 },
      ]
    case 'swipeThreshold':
    case 'choiceTap':
    case 'voiceStart':
    case 'voiceStop':
      return null
  }
}

export function renderNotes(notes: readonly ToneNote[], sampleRate: number = SAMPLE_RATE): Float32Array {
  let totalDuration = 0
  for (const note of notes) {
    const end = note.start + note.duration
    if (end > totalDuration) totalDuration = end
  }
  const sampleCount = Math.max(1, Math.ceil(totalDuration * sampleRate))
  const mix = new Float32Array(sampleCount)
  const twoPi = 2 * Math.PI

  for (const note of notes) {
    const startIndex = Math.max(0, Math.round(note.start * sampleRate))
    const length = Math.max(1, Math.round(note.duration * sampleRate))
    const attack = Math.min(0.008, note.duration * 0.25)
    const release = Math.min(0.014, note.duration * 0.3)
    const decayBase = Math.max(0.02, note.duration)

    for (let offset = 0; offset < length; offset++) {
      const index = startIndex + offset
      if (index >= sampleCount) break
      const t = offset / sampleRate
      const remaining = note.duration - t

      const attackEnv = t < attack ? 0.5 * (1 - Math.cos((Math.PI * t) / attack)) : 1
      const releaseEnv = remaining < release ? 0.5 * (1 - Math.cos((Math.PI * Math.max(0, remaining)) / release)) : 1
      const decay = Math.exp((-4.2 * t) / decayBase)
      const envelope = attackEnv * releaseEnv * decay

      const fundamental = Math.sin(twoPi * note.frequency * t)
      const overtone = Math.sin(twoPi * note.frequency * 2 * t) * Math.exp((-8 * t) / decayBase)
      mix[index] += (fundamental + note.harmonicMix * overtone) * note.amplitude * envelope
    }
  }

  for (let i = 0; i < sampleCount; i++) {
    const value = mix[i]
    if (value > MAX_AMPLITUDE) mix[i] = MAX_AMPLITUDE
    else if (value < -MAX_AMPLITUDE) mix[i] = -MAX_AMPLITUDE
  }
  return mix
}

export function renderCueSamples(cue: FeedbackCue, sampleRate: number = SAMPLE_RATE): Float32Array | null {
  const notes = cueRecipe(cue)
  if (!notes || notes.length === 0) return null
  return renderNotes(notes, sampleRate)
}

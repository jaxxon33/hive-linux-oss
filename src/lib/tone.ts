import { theme } from './theme.svelte'
import type { TriageStatus } from './types'

/** docs/reference/PALETTE.md (Catppuccin Mocha). */
const DARK = {
  red: '#f38ba8',
  yellow: '#f9e2af',
  green: '#a6e3a1',
  cyan: '#89dceb',
  muted: '#b4bcdc',
  background: '#1e1e2e',
  elevated: '#181825',
  panel: '#11111b',
  border: '#313244',
  accent: '#89b4fa',
  darkText: '#1e1e2e',
}

/** Light page: deeper fills so cells stand out from white in daylight (same values as hive-apple). */
const LIGHT: typeof DARK = {
  red: '#e85c7c',
  yellow: '#eeb84c',
  green: '#6ec062',
  cyan: '#00737f',
  muted: '#444860',
  background: '#ffffff',
  elevated: '#f4f5f8',
  panel: '#e8eaf0',
  border: '#d0d4e0',
  accent: '#6092f0',
  darkText: '#1e1e2e',
}

type Palette = typeof DARK
/** Reads follow the current appearance, so templates update when it changes. */
export const PALETTE = {} as Palette
for (const key of Object.keys(DARK) as (keyof Palette)[]) {
  Object.defineProperty(PALETTE, key, { enumerable: true, get: () => (theme.light ? LIGHT : DARK)[key] })
}

/** Attention state, independent of the working indicator. */
export type Tone = 'fresh' | 'done' | 'inFlight' | 'quiet'
export const toneText = PALETTE.darkText
export const toneInk = (tone: Tone) => tone === 'quiet' ? PALETTE.muted : PALETTE.darkText
export function toneFill(tone: Tone): string {
  return { fresh: PALETTE.red, done: PALETTE.green, inFlight: PALETTE.accent, quiet: PALETTE.border }[tone]
}
export function toneLabel(tone: Tone): string {
  return { fresh: 'Needs attention', done: 'Ready to settle', inFlight: 'Waiting', quiet: 'Quiet' }[tone]
}
export function channelTone(status: TriageStatus, freshCount: number, threads: Tone[] = []): Tone {
  if (status === 'needs_you') {
    for (const state of ['fresh', 'done'] as const) if (threads.includes(state)) return state
    return 'fresh'
  }
  return status === 'in_flight' ? 'inFlight' : 'quiet'
}
export function threadTone(status: TriageStatus, fresh: boolean, report?: string | null, followUpDue = false): Tone {
  if (status === 'needs_you') {
    if (report === 'question' || report === 'review' || followUpDue) return 'fresh'
    if (report === 'done') return 'done'
    // No separate "Look soon" state for old untagged threads (Paul, 2026-10-11).
    return 'fresh'
  }
  return status === 'in_flight' ? 'inFlight' : 'quiet'
}

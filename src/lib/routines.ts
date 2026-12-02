// Routines: scheduled Buzz workflows that post `@Agent task` into a project.
// hive-api lists them (/api/routines); Rust signs create/pause/delete for the
// owner. Same rules as Apple's Routine.swift.

export interface RoutineRun {
  status: string
  result: 'ok' | 'waiting' | 'noReply' | 'running' | 'failed' | 'unknown'
  startedAt: string | null
  error: string | null
  messageId: string | null
  replies: number | null
  /** True once the routine's chosen agent replied (hive-api). */
  agentReplied?: boolean
}
export interface Routine {
  id: string
  name: string
  ownerPubkey: string
  channelId: string | null
  channelName: string | null
  text: string | null
  cron: string | null
  interval: string | null
  description: string | null
  /** The agent Hive recorded (`agent=<hex>`); only its reply counts as Answered. */
  agentPubkey?: string | null
  enabled: boolean
  editable: boolean
  revision: string | null
  nextRunAt: string | null
  updatedAt: string | null
  lastRun: RoutineRun | null
}
export type RepeatKind = 'daily' | 'days' | 'hours'
export interface RoutineSchedule {
  repeat: RepeatKind
  hour: number
  minute: number
  /** 0 = Sunday … 6 = Saturday, local. */
  days: number[]
  everyHours: number
  timeZone: string
}
/** What Rust signs. Rust re-validates every field. */
export interface RoutineDraft {
  id: string
  channelId: string
  revision: string | null
  name: string
  text: string
  description: string
  cron: string | null
  interval: string | null
  enabled: boolean
}

export const DAY_NAMES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']
export const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MARKER = 'hive-routine v1'

export function localZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

export function defaultSchedule(): RoutineSchedule {
  return { repeat: 'daily', hour: 7, minute: 0, days: [1, 2, 3, 4, 5], everyHours: 6, timeZone: localZone() }
}

export function validZone(zone: string): boolean {
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return true } catch { return false }
}

export function scheduleValid(s: RoutineSchedule): boolean {
  const time = Number.isInteger(s.hour) && s.hour >= 0 && s.hour < 24 && Number.isInteger(s.minute) && s.minute >= 0 && s.minute < 60
  if (s.repeat === 'hours') return Number.isInteger(s.everyHours) && s.everyHours >= 1 && s.everyHours <= 24
  if (!time || !validZone(s.timeZone)) return false
  return s.repeat === 'daily' || (s.days.length > 0 && s.days.every((d) => Number.isInteger(d) && d >= 0 && d < 7))
}

/** Wall-clock parts of `at` in `zone`. */
function wall(at: Date, zone: string): { y: number; mo: number; d: number; h: number; mi: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  }).formatToParts(at)
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value)
  return { y: get('year'), mo: get('month'), d: get('day'), h: get('hour') % 24, mi: get('minute') }
}

/** Minutes `zone` is ahead of UTC at instant `at`. */
export function offsetMinutes(zone: string, at: Date): number {
  const w = wall(at, zone)
  const asUtc = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi)
  return Math.round((asUtc - Math.floor(at.getTime() / 60000) * 60000) / 60000)
}

/** The UTC trigger for the relay, using the offset at the next local occurrence. */
export function trigger(s: RoutineSchedule, now = new Date()): { cron: string | null; interval: string | null } {
  if (s.repeat === 'hours') return { cron: null, interval: `${s.everyHours}h` }
  const nowWall = wall(now, s.timeZone)
  const target = s.hour * 60 + s.minute
  let ahead = target - (nowWall.h * 60 + nowWall.mi)
  if (ahead <= 0) ahead += 1440
  if (s.repeat === 'days') {
    // The first run is the next chosen day, which may be after a clock change.
    const weekday = (minutes: number) => {
      const w = wall(new Date(now.getTime() + minutes * 60000), s.timeZone)
      return new Date(Date.UTC(w.y, w.mo - 1, w.d)).getUTCDay()
    }
    for (let i = 0; i < 7 && !s.days.includes(weekday(ahead)); i++) ahead += 1440
  }
  const offset = offsetMinutes(s.timeZone, new Date(now.getTime() + ahead * 60000))
  const utc = target - offset
  const shift = Math.floor(utc / 1440)
  const ofDay = ((utc % 1440) + 1440) % 1440
  const dayField = s.repeat === 'daily'
    ? '*'
    : [...new Set(s.days)].map((d) => (((d + shift) % 7) + 7) % 7).sort((a, b) => a - b).map((d) => DAY_NAMES[d]).join(',')
  return { cron: `${ofDay % 60} ${Math.floor(ofDay / 60)} * * ${dayField}`, interval: null }
}

const pad = (n: number) => String(n).padStart(2, '0')

export function describe(s: RoutineSchedule): string {
  if (s.repeat === 'hours') return `${MARKER} repeat=hours every=${s.everyHours}`
  let text = `${MARKER} repeat=${s.repeat} tz=${s.timeZone} at=${pad(s.hour)}:${pad(s.minute)}`
  if (s.repeat === 'days') text += ' days=' + [...new Set(s.days)].sort((a, b) => a - b).map((d) => DAY_NAMES[d]).join(',')
  return text
}

const HEX64 = /^[0-9a-f]{64}$/

/** The stored description: the schedule plus `agent=<hex>`, so hive-api can tell the agent's reply from a person's. */
export function describeWithAgent(s: RoutineSchedule, agentPubkey: string | null | undefined): string {
  const agent = agentPubkey?.toLowerCase()
  return agent && HEX64.test(agent) ? `${describe(s)} agent=${agent}` : describe(s)
}

export function parseSchedule(description: string | null | undefined): RoutineSchedule | null {
  if (!description || !description.startsWith(MARKER + ' ')) return null
  const fields: Record<string, string> = {}
  for (const part of description.slice(MARKER.length + 1).split(' ')) {
    const i = part.indexOf('=')
    if (i > 0) fields[part.slice(0, i)] = part.slice(i + 1)
  }
  const repeat = fields.repeat as RepeatKind
  if (!['daily', 'days', 'hours'].includes(repeat)) return null
  const s = defaultSchedule()
  s.repeat = repeat
  if (repeat === 'hours') {
    if (!/^\d+$/.test(fields.every ?? '')) return null
    s.everyHours = Number(fields.every)
  } else {
    const at = /^(\d{1,2}):(\d{2})$/.exec(fields.at ?? '')
    if (!at || !fields.tz || !validZone(fields.tz)) return null
    s.timeZone = fields.tz; s.hour = Number(at[1]); s.minute = Number(at[2])
    if (repeat === 'days') s.days = (fields.days ?? '').split(',').map((d) => DAY_NAMES.indexOf(d)).filter((d) => d >= 0)
  }
  return scheduleValid(s) ? s : null
}

export function timeLabel(s: RoutineSchedule): string {
  const date = new Date(Date.UTC(2026, 0, 1, s.hour, s.minute))
  return date.toLocaleTimeString([], { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' })
}

export function summary(s: RoutineSchedule): string {
  const zone = s.timeZone === localZone() ? '' : ` (${s.timeZone})`
  if (s.repeat === 'hours') return s.everyHours === 1 ? 'Every hour' : `Every ${s.everyHours} hours`
  if (s.repeat === 'daily') return `Every day at ${timeLabel(s)}${zone}`
  const sorted = [...new Set(s.days)].sort((a, b) => a - b)
  const names = sorted.join(',') === '1,2,3,4,5' ? 'Weekdays' : sorted.map((d) => SHORT_DAYS[d]).join(', ')
  return `${names} at ${timeLabel(s)}${zone}`
}

export function scheduleLabel(r: Routine): string {
  const s = parseSchedule(r.description)
  if (s) return summary(s)
  if (r.cron) return `Cron ${r.cron} (UTC)`
  if (r.interval) return `Every ${r.interval}`
  return 'Unknown schedule'
}

/** True when daylight saving moved the local time this routine was set for. */
export function drifted(r: Routine, now = new Date()): boolean {
  const s = parseSchedule(r.description)
  if (!s || s.repeat === 'hours' || !r.cron) return false
  return trigger(s, now).cron !== r.cron
}

export const routineResultLabels: Record<string, string> = {
  ok: 'Answered', waiting: 'Waiting for reply', noReply: 'No reply', running: 'Running', failed: 'Failed', unknown: 'Unknown',
}
export function resultLabel(r: Routine): string {
  return r.lastRun ? routineResultLabels[r.lastRun.result] ?? 'Unknown' : 'Not run yet'
}

/** The message each run posts; the agent's exact display name wakes it. */
export function routineMessage(agentName: string, task: string): string {
  return `@${agentName} ${task.trim()}`
}

export function defaultName(task: string): string {
  const words = task.trim().split(/\s+/).filter(Boolean).slice(0, 6).join(' ')
  return words ? words.slice(0, 60) : 'Routine'
}

/** Splits "@Name task" against the project's member names (longest wins). */
export function splitMessage(text: string, names: { pubkey: string; title: string }[]): { pubkey: string; task: string } | null {
  const match = names
    .filter((n) => text === `@${n.title}` || text.startsWith(`@${n.title} `))
    .sort((a, b) => b.title.length - a.title.length)[0]
  return match ? { pubkey: match.pubkey, task: text.slice(match.title.length + 1).trim() } : null
}

export function draftFor(
  base: { id: string; channelId: string; revision: string | null; enabled: boolean },
  name: string, text: string, schedule: RoutineSchedule, agentPubkey: string | null, now = new Date(),
): RoutineDraft {
  const t = trigger(schedule, now)
  return { ...base, name, text, description: describeWithAgent(schedule, agentPubkey), cron: t.cron, interval: t.interval }
}

/** Pause, resume or fix the time of a Hive-made routine, keeping its intent. */
export function resignDraft(r: Routine, enabled: boolean, now = new Date()): RoutineDraft | null {
  const s = parseSchedule(r.description)
  if (!r.editable || !s || !r.channelId || !r.text || !r.revision) return null
  return draftFor({ id: r.id, channelId: r.channelId, revision: r.revision, enabled }, r.name, r.text, s, r.agentPubkey ?? null, now)
}

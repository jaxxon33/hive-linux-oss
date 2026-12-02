export interface ScheduledJob {
  id: string
  name: string
  host: string
  schedule: string
  controllable: boolean
  enabled: boolean | null
  result: 'ok' | 'failed' | 'running' | 'never' | 'unknown'
  lastRunAt: string | null
  nextRunAt: string | null
  error: string | null
}
export interface JobsSnapshot {
  configured: boolean
  collectedAt: string
  jobs: ScheduledJob[]
}
export function jobTime(value: string | null): string {
  if (!value) return 'Unavailable'
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'Unavailable'
}
export const resultLabels = { ok: 'OK', failed: 'Failed', running: 'Running', never: 'Not run yet', unknown: 'Unknown' }

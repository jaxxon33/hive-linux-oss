export function parse(text: string | null | undefined): number | null {
  if (!text) return null
  const ms = Date.parse(text)
  return Number.isNaN(ms) ? null : ms
}

export function relative(text: string, now = Date.now()): string {
  const ms = parse(text)
  if (ms === null) return ''
  const minutes = Math.trunc((now - ms) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  if (minutes < 60 * 24) return `${Math.trunc(minutes / 60)}h ago`
  return `${Math.trunc(minutes / 1440)}d ago`
}

/** Format an optional ISO timestamp as a relative label, falling back to the raw value if unparseable. */
export function formatUpdatedAt(text: string | null | undefined, now = Date.now()): string | null {
  const trimmed = text?.trim()
  if (!trimmed) return null
  return relative(trimmed, now) || trimmed
}

/** Needs-you threads older than this are backlog (the web hive uses 48h too). */
export function isRecent(text: string, hours = 48, now = Date.now()): boolean {
  const ms = parse(text)
  return ms !== null && now - ms < hours * 3600_000
}

/** Ephemeral activity is independent of triage's longer-lived in-flight status. */
export interface WorkingActivity {
  generatedAt: string
  entries: { channelId: string; rootId: string; pubkey: string; expiresAt: string }[]
}
export function isWorking(snapshot: WorkingActivity | null, now: number,
  match: { channelId?: string; rootId?: string; pubkey?: string }): boolean {
  if (!snapshot) return false
  const age = now - Date.parse(snapshot.generatedAt)
  if (!Number.isFinite(age) || age < -5000 || age >= 35_000) return false
  return snapshot.entries.some(e =>
    (!match.channelId || e.channelId.toLowerCase() === match.channelId.toLowerCase()) &&
    (!match.rootId || e.rootId.toLowerCase() === match.rootId.toLowerCase()) &&
    (!match.pubkey || e.pubkey.toLowerCase() === match.pubkey.toLowerCase()) &&
    Date.parse(e.expiresAt) > now)
}

export interface ChangeSnapshot { cursor: string; dataCursor: string; working: WorkingActivity }

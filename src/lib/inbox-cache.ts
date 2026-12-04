import type { TriagePayload } from './types'

/**
 * The last inbox, saved so Hive opens straight away and still reads offline
 * (agreed with the Apple client, 2026-12-04). Only the compact inbox is kept,
 * never thread bodies. The key comes from the Rust layer: it binds the pinned
 * installation, owner and pairing token without exposing the token here.
 */
const SLOT = 'hive.inbox.v1'
export const INBOX_MAX_AGE_MS = 7 * 24 * 3600_000

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
interface Saved {
  key: string
  savedAt: number
  payload: TriagePayload
}

export function saveInbox(storage: Store, key: string, payload: TriagePayload, now: number) {
  try {
    storage.setItem(SLOT, JSON.stringify({ key, savedAt: now, payload } satisfies Saved))
  } catch {
    /* full or unavailable: opening just waits for the server */
  }
}

/** The saved inbox for this key, or null. A mismatched, stale or broken entry is removed. */
export function loadInbox(storage: Store, key: string | null, now: number): { payload: TriagePayload; savedAt: number } | null {
  let saved: Saved | null = null
  try {
    saved = JSON.parse(storage.getItem(SLOT) ?? 'null') as Saved | null
  } catch {
    saved = null
  }
  const usable = !!key && !!saved && saved.key === key && typeof saved.savedAt === 'number' &&
    now - saved.savedAt <= INBOX_MAX_AGE_MS && now >= saved.savedAt && Array.isArray(saved.payload?.threads)
  if (!usable) {
    clearInbox(storage)
    return null
  }
  return { payload: saved!.payload, savedAt: saved!.savedAt }
}

export function clearInbox(storage: Store) {
  try {
    storage.removeItem(SLOT)
  } catch {
    /* nothing saved */
  }
}

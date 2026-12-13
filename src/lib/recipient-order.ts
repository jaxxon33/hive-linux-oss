/** Agents Paul sends to most come first, then A–Z (Paul, 2026-10-09;
 *  hive-apple RecipientOrder). The server's counts cover every device and
 *  thread replies; this device's counts are the fallback for older servers. */
export const RECIPIENT_USE_KEY = 'hive2.recipientUse'

type Uses = Record<string, number>

export function recipientCounts(server: Uses | null | undefined, storage: Pick<Storage, 'getItem'> | null = safeStorage()): Uses {
  return server && Object.keys(server).length > 0 ? server : recipientUses(storage)
}

export function recipientUses(storage: Pick<Storage, 'getItem'> | null = safeStorage()): Uses {
  try {
    const raw = JSON.parse(storage?.getItem(RECIPIENT_USE_KEY) ?? '{}')
    return raw && typeof raw === 'object' ? (raw as Uses) : {}
  } catch {
    return {}
  }
}

export function sortRecipients<T extends { pubkey: string; title: string }>(items: T[], uses: Uses = recipientUses()): T[] {
  return [...items].sort((a, b) => {
    const diff = (uses[b.pubkey.toLowerCase()] ?? 0) - (uses[a.pubkey.toLowerCase()] ?? 0)
    if (diff !== 0) return diff
    const name = a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })
    if (name !== 0) return name
    return a.pubkey < b.pubkey ? -1 : a.pubkey > b.pubkey ? 1 : 0
  })
}

export function recordRecipients(pubkeys: string[], storage: Pick<Storage, 'getItem' | 'setItem'> | null = safeStorage()) {
  if (!storage) return
  const uses = recipientUses(storage)
  for (const key of new Set(pubkeys.map((p) => p.toLowerCase()))) uses[key] = (uses[key] ?? 0) + 1
  try {
    storage.setItem(RECIPIENT_USE_KEY, JSON.stringify(uses))
  } catch {
    /* storage may be full or unavailable */
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

import { parse } from './dates'
import type { SearchHit } from './types'

/** Home search groups by project. A thread search is one list. */
export function groupSearchHits(
  hits: SearchHit[],
  inThread: boolean,
): { name: string; hits: SearchHit[] }[] {
  const order: string[] = []
  const buckets = new Map<string, SearchHit[]>()
  for (const hit of hits) {
    const name = inThread ? 'Messages' : hit.channelName
    let group = buckets.get(name)
    if (!group) {
      group = []
      buckets.set(name, group)
      order.push(name)
    }
    group.push(hit)
  }
  return order.map((name) => ({ name, hits: buckets.get(name) ?? [] }))
}

/**
 * Paul (2026-11-10): app-wide search shows the most recent thread first, one row
 * per thread (its newest matching message) — not grouped by channel. Ties keep
 * the server's order. (Port of SearchHit.newestPerThread on Apple.)
 */
export function newestPerThread(hits: SearchHit[]): SearchHit[] {
  const ordered = hits
    .map((hit, offset) => ({ hit, offset, at: parse(hit.createdAt) ?? -Infinity }))
    .sort((a, b) => (a.at !== b.at ? b.at - a.at : a.offset - b.offset))
    .map((x) => x.hit)
  const seen = new Set<string>()
  return ordered.filter((hit) => (seen.has(hit.rootId) ? false : (seen.add(hit.rootId), true)))
}

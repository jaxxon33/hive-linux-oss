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

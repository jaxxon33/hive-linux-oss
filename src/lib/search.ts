import { parse } from './dates'
import type { SearchHit } from './types'

export interface SearchStateCallbacks {
  search: (text: string) => Promise<SearchHit[]>
  formatError: (error: unknown) => string
  onHits: (hits: SearchHit[]) => void
  onSearching: (searching: boolean) => void
  onError: (error: string | null) => void
  delayMs?: number
}

export interface SearchController {
  schedule: (query: string) => void
  submit: (query: string) => void
  cancel: () => void
}

/**
 * Coordinates debounced input searches and immediate Enter/Search-key submits
 * while dropping late responses from superseded or cancelled queries.
 */
export function createSearchController(opts: SearchStateCallbacks): SearchController {
  const delayMs = opts.delayMs ?? 250
  let timer: ReturnType<typeof setTimeout> | undefined
  let requestGen = 0

  async function run(text: string, gen: number) {
    if (gen !== requestGen) return
    try {
      const items = await opts.search(text)
      if (gen !== requestGen) return
      opts.onHits(items)
      opts.onSearching(false)
    } catch (e) {
      if (gen !== requestGen) return
      opts.onError(opts.formatError(e))
      opts.onHits([])
      opts.onSearching(false)
    }
  }

  function start(query: string, immediate: boolean) {
    clearTimeout(timer)
    const gen = ++requestGen
    const text = query.trim()
    opts.onHits([])
    opts.onError(null)
    if (text.length < 2) {
      opts.onSearching(false)
      return
    }
    opts.onSearching(true)
    if (immediate) {
      void run(text, gen)
    } else {
      timer = setTimeout(() => void run(text, gen), delayMs)
    }
  }

  return {
    schedule: (query) => start(query, false),
    submit: (query) => start(query, true),
    cancel: () => {
      clearTimeout(timer)
      ++requestGen
    },
  }
}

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
 * App-wide search shows the most recent thread first, one row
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

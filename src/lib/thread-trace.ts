import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex } from '@noble/hashes/utils'

type Step = 'card' | 'ignored' | 'keyboard' | 'search' | 'notification' | 'resume' | 'route' | 'visible'
  | 'reply' | 'send' | 'submit' | 'blocked' | 'superseded' | 'sent' | 'failed'
type Entry = { time: string; step: Step; thread?: string; screen?: string; movementMS?: number; previousSlot?: string }

const key = 'hive.thread-trace.v1'
const reference = (id?: string | null) => id ? bytesToHex(sha256(new TextEncoder().encode(id)).slice(0, 6)) : undefined

/** Never accept a free-form message or query. Storage failure must not disable the destination check. */
export class ThreadTrace {
  constructor(private storage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) {}

  read(): Entry[] {
    try {
      const rows = JSON.parse(this.storage().getItem(key) ?? '[]')
      return Array.isArray(rows) ? rows.slice(-100).filter(row => row && typeof row === 'object') : []
    } catch { return [] }
  }

  record(step: Step, root?: string | null, screen?: string | null, movementMS?: number, previousSlot?: string) {
    try {
      const rows = this.read()
      rows.push({ time: new Date().toISOString(), step, thread: reference(root), screen: reference(screen), movementMS, previousSlot: reference(previousSlot) })
      this.storage().setItem(key, JSON.stringify(rows.slice(-100)))
    } catch { /* Storage can be unavailable or full. */ }
  }

  clear() {
    try { this.storage().removeItem(key) } catch { /* Nothing accessible. */ }
  }

  report() {
    return this.read().reverse().map(row => [
      row.time, row.step, row.thread, row.screen && 'screen ' + row.screen,
      row.movementMS != null && 'moved ' + row.movementMS + 'ms ago',
      row.previousSlot && 'previous slot ' + row.previousSlot,
    ].filter(Boolean).join(' ')).join('\n')
  }

  allows(root: string, screen: string | null, step: 'send' | 'submit') {
    const matches = !!root && root === screen
    this.record(matches ? step : 'blocked', root, screen)
    return matches
  }
}

export const trace = new ThreadTrace(() => localStorage)

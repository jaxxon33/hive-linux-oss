// Unsent work in this browser: drafts, and signed events still waiting for a
// receipt. Everything here is text the owner typed or public signed events;
// keys and the owner's session are never in it.
import type { Draft, ProjectDraft } from '../types'
import { failure } from './http'
import type { SignedEvent } from './signer'

const PREFIX = 'hive.web.'

function slot<T>(name: string) {
  const id = (key: string) => `${PREFIX}${name}|${key}`
  return {
    get(key: string): T | null {
      try {
        return JSON.parse(localStorage.getItem(id(key)) ?? 'null') as T | null
      } catch {
        return null
      }
    },
    set(key: string, value: T) {
      try {
        localStorage.setItem(id(key), JSON.stringify(value))
      } catch {
        throw failure('storage', "Couldn't save this in the browser, so it was not sent. Free some space and try again.")
      }
    },
    clear: (key: string) => localStorage.removeItem(id(key)),
    /** What follows `prefix` in each saved key. */
    keys: (prefix: string) => Object.keys(localStorage).filter(k => k.startsWith(id(prefix))).map(k => k.slice(id(prefix).length)),
    clearAll(prefix: string) {
      for (const key of Object.keys(localStorage)) if (key.startsWith(id(prefix))) localStorage.removeItem(key)
    },
  }
}

export type StoredDraft = Omit<Draft, 'pending'> & { pending: SignedEvent | null }
export type StoredProject = Omit<ProjectDraft, 'event'> & { event: SignedEvent | null }

const stored = slot<StoredDraft>('draft')
export const drafts = {
  ...stored,
  get: (key: string): StoredDraft => ({ text: '', recipients: [], attachments: [], pending: null, ...stored.get(key) }),
  /** Keep a draft, or drop it once there is nothing in it. */
  set(key: string, draft: StoredDraft) {
    if (draft.text || draft.recipients.length || draft.attachments.length || draft.pending) stored.set(key, draft)
    else stored.clear(key)
  },
  /** The text of each unconfirmed message under `prefix`, by the rest of its key. */
  pendingFor(prefix: string): Record<string, string> {
    return Object.fromEntries(stored.keys(prefix).flatMap(rest => {
      const pending = stored.get(prefix + rest)?.pending
      return pending ? [[rest, pending.content]] : []
    }))
  },
}
export const actions = slot<SignedEvent>('action')
export const projects = slot<StoredProject>('project')

/** Signing out leaves nothing behind, in case the computer is shared. */
export function forgetEverything() {
  for (const key of Object.keys(localStorage)) if (key.startsWith(PREFIX)) localStorage.removeItem(key)
}

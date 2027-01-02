// TVs and other displays (hive-api `/api/displays`, docs/DISPLAYS.md there).
import type { Segment } from './text'

export type DisplayState = 'offline' | 'in_use' | 'ready' | 'sending' | 'displayed' | 'unconfirmed' | 'turning_off'

export interface Display {
  id: string
  name: string
  /** Hive can turn it on and off. */
  canPower: boolean
  /** Added with a code, so it can be renamed and removed. */
  canEdit: boolean
  /** A newer server may add states; treat an unknown one as "connected". */
  state: DisplayState | (string & {})
  /** The state in plain words, written by the server. */
  detail: string
  showing: { kind: string; title: string; since: string | null } | null
}

export interface DisplayList {
  displays: Display[]
  /** What to open on a new display. */
  addUrl: string
}

/** Reply of a displays request: the status, and the body or its error. */
export interface DisplaysHttp {
  status: number
  body: Partial<DisplayList> & { error?: string }
}

/** What this app may do with displays on the connected server. */
export type DisplayAccess = 'none' | 'locked' | 'ready'

/** An older server answers 404; a device the owner has not allowed gets 401/403. */
export function displayAccess(http: DisplaysHttp): DisplayAccess | null {
  if (http.status === 200 && Array.isArray(http.body.displays)) return 'ready'
  if (http.status === 401 || http.status === 403) return 'locked'
  return http.status === 404 ? 'none' : null
}

/** One thing in a post that a display can show. */
export interface TvItem {
  kind: 'image' | 'video' | 'link'
  url: string
  label: string
}

const MAX_LINKS = 12

/** Pictures, Drive files and web links of a post, in that order, without repeats. */
export function tvItems(shots: string[], videos: string[], segments: Segment[]): TvItem[] {
  const items: TvItem[] = shots.map((url, i) => ({ kind: 'image', url, label: shots.length > 1 ? `Picture ${i + 1}` : 'Picture' }))
  items.push(...videos.map((url, i): TvItem => ({ kind: 'video', url, label: videos.length > 1 ? `Drive video ${i + 1}` : 'Drive video' })))
  const seen = new Set<string>()
  for (const s of segments) {
    if (s.type !== 'link' || !/^https?:\/\//i.test(s.href) || seen.has(s.href)) continue
    seen.add(s.href)
    if (shots.includes(s.href) || /^https:\/\/drive\.google\.com\/(file|open|uc)/.test(s.href)) continue
    items.push({ kind: 'link', url: s.href, label: linkLabel(s.text, s.href) })
    if (seen.size >= MAX_LINKS) break
  }
  return items
}

function linkLabel(text: string, href: string): string {
  const plain = text.trim()
  return plain && plain !== href ? plain : href.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')
}

/** Whether Hive could still be turning it on or waiting for it. */
export const settling = (d: Display | undefined): boolean => d?.state === 'sending' || d?.state === 'turning_off'

/** `ABCD-EFGH` as typed from a TV, in any case, with or without the dash. */
export function cleanCode(typed: string): string | null {
  const code = typed.toUpperCase().replace(/[^A-Z0-9]/g, '')
  return code.length === 8 ? code : null
}

/** Ask the server to allow this paired device to use TVs, signed with the owner's key. */
export async function allowThisDevice(
  deviceStatus: () => Promise<{ id?: string | null }>,
  setDisplays: (id: string, allowed: boolean) => Promise<void>,
): Promise<string> {
  const status = await deviceStatus()
  const id = status.id?.trim()
  if (!id) throw new Error('Connect this device in Settings first.')
  await setDisplays(id, true)
  return 'This device can use your TVs.'
}

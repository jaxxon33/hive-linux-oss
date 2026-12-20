// Google Drive video links in a post. Hive API says which of them it can play
// (videos in folders shared with it); the rest stay plain links.
import { convertFileSrc } from '@tauri-apps/api/core'

const DRIVE_FILE =
  /https:\/\/drive\.google\.com\/(?:file\/(?:u\/\d+\/)?d\/|(?:open|uc)\?(?:[^\s<>"()]*&)?id=)([A-Za-z0-9_-]{20,100})/g

/** At most this many cards per post. */
export const MAX_DRIVE_VIDEOS = 24

/** Drive file links in a post, one canonical `.../view` URL per file, in order. */
export function driveLinks(content: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const m of content.matchAll(DRIVE_FILE)) {
    if (seen.has(m[1])) continue
    seen.add(m[1])
    out.push(`https://drive.google.com/file/d/${m[1]}/view`)
    if (out.length === MAX_DRIVE_VIDEOS) break
  }
  return out
}

/** What Rust reports for a Drive video it can play. */
export interface DriveVideo {
  name: string
  mimeType: string
  size: number | null
  /** Plays the video through the `hivevideo` scheme for a few hours. */
  ticket: string
}

/** The file name without its extension. */
export function videoTitle(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

/** Where `<video>` loads a ticket from (Rust streams it; the webview stays offline). */
export const videoSrc = (ticket: string) => convertFileSrc(ticket, 'hivevideo')

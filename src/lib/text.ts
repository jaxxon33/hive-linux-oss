// Message text: a small, safe inline-Markdown subset, @mentions and screenshot discovery.
// Nothing here produces HTML; the UI renders the segments as text nodes.

export type Segment =
  | { type: 'text'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'italic'; text: string }
  | { type: 'code'; text: string }
  | { type: 'link'; text: string; href: string }
  | { type: 'mention'; text: string; name: string }

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\((?:https?:\/\/[^\s)]+|hive2:\/\/thread\/[0-9a-fA-F]{64}(?:\/?(?:[?#][^\s)]*)?)?)\))|((?:https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]|hive2:\/\/thread\/[0-9a-fA-F]{64}(?:\/(?=[?#\s<>()[\].,;:!?'"]|$)|(?=[?#\s<>()[\].,;:!?'"]|$))(?:[?#][^\s<>()]*[^\s<>().,;:!?'"])?))|(\*[^*\n]+\*)/gi

const THREAD_WEB_HOST = 'x.net.au'
const THREAD_WEB_PATH = '/hive/thread/'
const THREAD_ID = /^[0-9a-f]{64}$/

/**
 * The thread a `hive2://thread/<id>` or `https://x.net.au/hive/thread/<id>` link
 * points at, or null for any other URL. Mirrors `NeedsYouLink.rootId` on Apple.
 */
export function threadLinkRootId(href: string): string | null {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return null
  }
  if (url.username !== '' || url.password !== '' || url.port !== '') return null
  let raw: string
  if (url.protocol === 'https:') {
    if (url.hostname.toLowerCase() !== THREAD_WEB_HOST || !url.pathname.startsWith(THREAD_WEB_PATH)) return null
    raw = url.pathname.slice(THREAD_WEB_PATH.length)
  } else if (url.protocol === 'hive2:') {
    if (url.hostname.toLowerCase() !== 'thread' || !url.pathname.startsWith('/')) return null
    raw = url.pathname.slice(1)
  } else {
    return null
  }
  if (raw.endsWith('/')) raw = raw.slice(0, -1)
  const id = raw.toLowerCase()
  return THREAD_ID.test(id) ? id : null
}

/** Route a tapped message link: Hive thread links stay in-app; other http(s) links open externally. */
export function openMessageLink(
  href: string,
  actions: { openThread: (rootId: string) => void; openExternal: (url: string) => void },
): 'thread' | 'external' | 'ignored' {
  const rootId = threadLinkRootId(href)
  if (rootId) {
    actions.openThread(rootId)
    return 'thread'
  }
  if (/^https?:\/\//i.test(href)) {
    actions.openExternal(href)
    return 'external'
  }
  return 'ignored'
}

/** Split inline Markdown into segments (whitespace preserved). */
export function inlineSegments(text: string): Segment[] {
  const out: Segment[] = []
  let last = 0
  for (const m of text.matchAll(INLINE)) {
    const index = m.index ?? 0
    if (index > last) out.push({ type: 'text', text: text.slice(last, index) })
    const raw = m[0]
    if (m[1]) out.push({ type: 'code', text: raw.slice(1, -1) })
    else if (m[2]) out.push({ type: 'bold', text: raw.slice(2, -2) })
    else if (m[3]) {
      const close = raw.indexOf('](')
      out.push({ type: 'link', text: raw.slice(1, close), href: raw.slice(close + 2, -1) })
    } else if (m[4]) out.push({ type: 'link', text: raw, href: raw })
    else out.push({ type: 'italic', text: raw.slice(1, -1) })
    last = index + raw.length
  }
  if (last < text.length) out.push({ type: 'text', text: text.slice(last) })
  return out
}

/** Colour @mentions: split text segments around `@name` (longest known names first). */
export function withMentions(segments: Segment[], mentionNames: string[]): Segment[] {
  const names = [...new Set(mentionNames.filter(Boolean))].sort((a, b) => b.length - a.length).map(escapeRegex)
  const alternatives = [...names, '[\\p{L}\\p{N}_-]+'].join('|')
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])@(?:${alternatives})(?![\\p{L}\\p{N}_-])`, 'gu')
  const out: Segment[] = []
  for (const seg of segments) {
    if (seg.type !== 'text') {
      out.push(seg)
      continue
    }
    let last = 0
    for (const m of seg.text.matchAll(re)) {
      const index = m.index ?? 0
      if (index > last) out.push({ type: 'text', text: seg.text.slice(last, index) })
      out.push({ type: 'mention', text: m[0], name: m[0].slice(1) })
      last = index + m[0].length
    }
    if (last < seg.text.length) out.push({ type: 'text', text: seg.text.slice(last) })
  }
  return out
}

/** Same display name, ignoring case (as @mentions are matched). */
export const sameName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const MD_IMAGE = /!\[[^\]\n]*\]\((https?:\/\/[^\s)]+)\)/g
const BARE_IMAGE = /https?:\/\/[^\s<>()]+?\.(?:png|jpe?g|gif|webp)(?![\w/])/gi
const RELAY_MEDIA = /^https:\/\/([^/]+)\/media\/[0-9a-f]{64}\.[a-z0-9]+$/i

/** Is this a relay media URL we may ask hive-api to fetch? */
export function isRelayMedia(url: string, mediaHost: string): boolean {
  const m = RELAY_MEDIA.exec(url)
  return m !== null && (mediaHost === '' || m[1].toLowerCase() === mediaHost.toLowerCase())
}

/**
 * Screenshots in a message: the `images` field first, then Markdown and bare
 * image URLs in the text. Only relay media is returned (it is fetched through
 * hive-api); other URLs stay as plain links.
 */
export function extractImages(content: string, images: string[] | undefined, mediaHost: string): string[] {
  const found: string[] = [...(images ?? [])]
  for (const m of content.matchAll(MD_IMAGE)) found.push(m[1])
  for (const m of content.matchAll(BARE_IMAGE)) found.push(m[0])
  const seen = new Set<string>()
  return found.filter((u) => isRelayMedia(u, mediaHost) && !seen.has(u) && !!seen.add(u))
}

/** Remove the image references we render as pictures, so they don't show twice. */
export function stripImageRefs(content: string, shown: string[]): string {
  if (shown.length === 0) return content
  const set = new Set(shown)
  return content
    .replace(MD_IMAGE, (whole, url: string) => (set.has(url) ? '' : whole))
    .replace(BARE_IMAGE, (url) => (set.has(url) ? '' : url))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Sniff an image type from magic bytes (the IPC gives raw bytes, no headers). */
export function sniffImageType(bytes: Uint8Array): string {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b)
  if (starts(0x89, 0x50, 0x4e, 0x47)) return 'image/png'
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'image/gif'
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45) return 'image/webp'
  return 'application/octet-stream'
}

/** Insert "@Name " into a draft, as picking an agent tile does. */
export function appendMention(text: string, title: string): string {
  return text + (text === '' || text.endsWith(' ') ? '' : ' ') + `@${title} `
}

export interface ComposerQuickPrompt {
  id: 'continue' | 'next-step'
  label: string
  text: string
  testId: string
}

/** One-tap prompts shown between Close and Send in the composer. */
export const COMPOSER_QUICK_PROMPTS: readonly ComposerQuickPrompt[] = [
  { id: 'continue', label: 'Continue', text: 'continue.', testId: 'composer-quick-continue' },
  {
    id: 'next-step',
    label: 'Next step?',
    text: "what's the next step or is this thread ready to be settled?",
    testId: 'composer-quick-next-step',
  },
] as const

function hasMention(text: string, title: string): boolean {
  if (!title) return true
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])@${escapeRegex(title)}(?![\\p{L}\\p{N}_-])`, 'u')
  return re.test(text)
}

/** Ensure every selected recipient is mentioned and append a one-tap quick prompt cleanly. */
export function composeQuickPrompt(text: string, recipientTitles: readonly string[], prompt: string): string {
  let base = text
  for (const title of recipientTitles) {
    if (!hasMention(base, title)) base = appendMention(base, title)
  }
  const trimmedEnd = base.replace(/[ \t]+$/, '')
  if (trimmedEnd === '') return prompt
  if (trimmedEnd.endsWith('\n')) return trimmedEnd + prompt
  if (trimmedEnd === prompt || trimmedEnd.endsWith(` ${prompt}`) || trimmedEnd.endsWith(`\n${prompt}`)) {
    return trimmedEnd
  }
  return `${trimmedEnd} ${prompt}`
}

/** False for a draft that is only the names of its recipients, which is not worth keeping (like the iPhone app). */
export function hasMessageContent(text: string, recipientTitles: readonly string[]): boolean {
  let rest = text
  for (const title of [...recipientTitles].sort((a, b) => b.length - a.length)) if (title) rest = rest.replaceAll(`@${title}`, '')
  return rest.trim() !== ''
}

/** Enter sends; Shift-Enter or any other modifier keeps the new line, and so does Enter while an
 * input method is composing (2026-10-15). */
export function enterSends(e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey' | 'isComposing' | 'keyCode'>): boolean {
  return e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && !e.isComposing && e.keyCode !== 229
}

// Block-level Markdown: GitHub-style tables and bullet/numbered lists. All
// other text stays a paragraph (whitespace preserved). Cells and list items
// are still plain text for inlineSegments; nothing becomes HTML.

export type Align = 'left' | 'center' | 'right' | null

export type Block =
  | { type: 'para'; text: string }
  | { type: 'table'; header: string[]; align: Align[]; rows: string[][] }
  | { type: 'list'; ordered: boolean; start: number; items: string[] }

const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/
const BULLET = /^\s{0,3}[-*•]\s+(.*)$/
const NUMBERED = /^\s{0,3}(\d{1,9})[.)]\s+(.*)$/

/** Split a table row into cells (outer pipes optional, `\|` stays a pipe). */
export function tableCells(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'))
}

const isRow = (line: string) => line.includes('|') && line.trim() !== ''

function alignOf(cell: string): Align {
  const left = cell.startsWith(':')
  const right = cell.endsWith(':')
  return left && right ? 'center' : right ? 'right' : left ? 'left' : null
}

/** Split message text into paragraphs, tables and lists. */
export function blocks(text: string): Block[] {
  const lines = text.split('\n')
  const out: Block[] = []
  let para: string[] = []
  const flush = () => {
    if (para.length) out.push({ type: 'para', text: para.join('\n') })
    para = []
  }
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const next = lines[i + 1]
    if (isRow(line) && next !== undefined && TABLE_RULE.test(next) && next.includes('-')) {
      const header = tableCells(line)
      const rule = tableCells(next)
      if (rule.length === header.length) {
        flush()
        const rows: string[][] = []
        i += 2
        while (i < lines.length && isRow(lines[i])) {
          const cells = tableCells(lines[i])
          rows.push(Array.from({ length: header.length }, (_, k) => cells[k] ?? ''))
          i++
        }
        out.push({ type: 'table', header, align: rule.map(alignOf), rows })
        continue
      }
    }
    const bullet = BULLET.exec(line)
    const numbered = NUMBERED.exec(line)
    if (bullet || numbered) {
      flush()
      const ordered = !bullet
      const items: string[] = []
      const start = numbered ? Number(numbered[1]) : 1
      while (i < lines.length) {
        const m = ordered ? NUMBERED.exec(lines[i]) : BULLET.exec(lines[i])
        if (!m) break
        items.push(ordered ? m[2] : m[1])
        i++
      }
      out.push({ type: 'list', ordered, start, items })
      continue
    }
    para.push(line)
    i++
  }
  flush()
  // Blank lines around a table or list are spacing, not content.
  return out
    .map((b) => (b.type === 'para' ? { ...b, text: b.text.replace(/^\n+|\n+$/g, '') } : b))
    .filter((b) => b.type !== 'para' || b.text.trim() !== '')
}

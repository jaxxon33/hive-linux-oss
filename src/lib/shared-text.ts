// Text that another Android app shares into Hive.

/** Shared text for the composer. Browsers send a page's title apart from its link. */
export function sharedText(text: string, subject: string | null): string {
  const body = text.trim()
  const title = subject?.trim() ?? ''
  return title && !body.includes(title) ? `${title}\n\n${body}` : body
}

/** Add shared text below what is already written, once. */
export function withShared(draft: string, shared: string): string {
  if (!draft.trim()) return shared
  return draft.includes(shared) ? draft : `${draft.trimEnd()}\n\n${shared}`
}

const LAST_PROJECT = 'hive.share.project'
export const lastSharedProject = (): string | null => {
  try { return localStorage.getItem(LAST_PROJECT) } catch { return null }
}
export function rememberSharedProject(channelId: string) {
  try { localStorage.setItem(LAST_PROJECT, channelId) } catch { /* only a convenience */ }
}

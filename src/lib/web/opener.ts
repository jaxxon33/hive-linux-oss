// Stands in for @tauri-apps/plugin-opener in the browser build.
export async function openUrl(url: string): Promise<void> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return
  const link = document.createElement('a')
  link.href = parsed.href
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  link.click()
}

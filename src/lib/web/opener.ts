// Stands in for @tauri-apps/plugin-opener in the browser build.
export async function openUrl(url: string): Promise<void> {
  const link = document.createElement('a')
  link.href = url
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  link.click()
}

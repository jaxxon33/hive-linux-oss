// Composer clipboard handling: a small, pure decision so the paste path is unit-testable
// (the app has no DOM test environment). Images on the clipboard attach like picked
// photos; text-only pastes are left for the browser's default text edit. (Paul, 2026-11-19.)

/// Returns the files a paste should attach, normalising unnamed clipboard images
/// (e.g. a wl-copy screenshot with no filename). Empty array means "let the default
/// text paste happen" — the caller must not preventDefault on it.
export function pastedFiles(clipboardData: DataTransfer | null): File[] {
  if (!clipboardData) return []
  const files = Array.from(clipboardData.files ?? [])
  if (files.length === 0) return []
  return files.map((f) => (f.name ? f : new File([f], 'pasted-image.png', { type: f.type || 'image/png' })))
}

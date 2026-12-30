import { describe, expect, it } from 'vitest'
import searchSrc from '../components/Search.svelte?raw'
import undoToastSrc from '../components/UndoToast.svelte?raw'
import quotaModalSrc from '../components/QuotaModal.svelte?raw'

describe('UX-1: Search, UndoToast, and QuotaModal accessibility', () => {
  it('Search uses search input type, polite live status, and explicit button types', () => {
    expect(searchSrc).toContain('type="search"')
    expect(searchSrc).toContain('role="status" aria-live="polite"')
    expect(searchSrc).not.toContain('<button class="card link search-hit"')
    expect(searchSrc).toContain('<button type="button" class="card link search-hit"')
  })

  it('UndoToast exposes polite atomic live region and explicit button type', () => {
    expect(undoToastSrc).toContain('role="status" aria-live="polite" aria-atomic="true"')
    expect(undoToastSrc).toContain('<button type="button" class="btn primary"')
  })

  it('QuotaModal exposes alert on exhaustion and progressbar semantics on meters', () => {
    expect(quotaModalSrc).toContain('role="alert">Quota exhausted')
    expect(quotaModalSrc).toContain('role="progressbar"')
    expect(quotaModalSrc).toContain('aria-valuenow={Math.round(used)}')
  })
})

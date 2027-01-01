import { compile } from 'svelte/compiler'
import { render } from 'svelte/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api', async (original) => ({
  ...(await original<typeof import('../lib/api')>()),
  api: new Proxy({} as Record<string, unknown>, { get: () => () => Promise.resolve(null) }),
}))

import Search from './Search.svelte'
import searchSrc from './Search.svelte?raw'

describe('Search modal parity', () => {
  it('renders a submittable search form with mobile keyboard hints and 3-line snippet clamp', () => {
    const html = render(Search, { props: { rootId: null } }).body
    expect(html).toContain('<form class="search-form')
    expect(html).toContain('type="search"')
    expect(html).toContain('autocapitalize="none"')
    expect(html).toContain('enterkeyhint="search"')
    expect(html).toContain('data-testid="hive-search-field"')

    const compiled = compile(searchSrc, { filename: 'Search.svelte', generate: 'client' })
    expect(compiled.warnings).toEqual([])
    expect(compiled.css?.code).toContain('-webkit-line-clamp: 3')
    expect(compiled.css?.code).toContain('line-clamp: 3')
    expect(compiled.css?.code).toContain('-webkit-box-orient: vertical')
    expect(compiled.css?.code).toContain('overflow: hidden')
    expect(searchSrc).toContain('onsubmit={submit}')
    expect(searchSrc).toContain('e.preventDefault()')
    expect(searchSrc).toContain('controller.submit(query)')
  })
})

import { compile } from 'svelte/compiler'
import { render } from 'svelte/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api', async (original) => ({
  ...(await original<typeof import('../lib/api')>()),
  api: new Proxy({} as Record<string, unknown>, { get: () => () => Promise.resolve(null) }),
}))

import Canvas from './Canvas.svelte'
import canvasSrc from './Canvas.svelte?raw'

describe('Canvas modal', () => {
  it('renders without compiler warnings and formats updatedAt relatively', () => {
    const html = render(Canvas, {
      props: { channelId: '11111111-1111-4111-8111-111111111111' },
    }).body
    expect(html).toContain('Project canvas')
    expect(html).toContain('Refresh')

    const compiled = compile(canvasSrc, { filename: 'Canvas.svelte', generate: 'client' })
    expect(compiled.warnings).toEqual([])

    expect(canvasSrc).toContain('formatUpdatedAt(updated, hive.now)')
    expect(canvasSrc).toContain('Updated {updatedLabel}')
    expect(canvasSrc).not.toContain('Updated {updated}')
    expect(canvasSrc).toContain('updated=null')
  })
})

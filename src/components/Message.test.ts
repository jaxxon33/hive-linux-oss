import { render } from 'svelte/server'
import { describe, expect, it } from 'vitest'
import Message from './Message.svelte'
import type { ThreadEvent } from '../lib/types'

const ID = '0a'.repeat(32)
const ROOT = '1b'.repeat(32)

function renderMessage(content: string) {
  const event: ThreadEvent = {
    id: '2c'.repeat(32),
    pubkey: '3d'.repeat(32),
    label: 'Ada',
    createdAt: '2027-01-01T00:00:00Z',
    content,
    mentionsOwner: false,
  }
  return render(Message, {
    props: { event, rootId: ROOT, mentionNames: [], mediaHost: null, now: Date.parse('2027-01-01T00:01:00Z') },
  }).body
}

describe('Message thread links', () => {
  it('renders both https and hive2 thread URLs as clickable links', () => {
    const html = renderMessage(`See https://x.net.au/hive/thread/${ID} and hive2://thread/${ID} and [other](hive2://thread/${ID}).`)
    expect(html).toContain(`href="https://x.net.au/hive/thread/${ID}"`)
    expect(html).toContain(`href="hive2://thread/${ID}"`)
  })

  it('does not linkify invalid hive2 or javascript links', () => {
    const html = renderMessage('Ignore hive2://home and [bad](javascript:alert(1)).')
    expect(html).not.toContain('<a ' )
  })
})

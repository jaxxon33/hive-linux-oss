import { describe, expect, it } from 'vitest'
import { appendMention, blocks, COMPOSER_QUICK_PROMPTS, composeQuickPrompt, enterSends, extractImages, hasMessageContent, inlineSegments, isRelayMedia, sniffImageType, stripImageRefs, tableCells, openMessageLink, threadLinkRootId, withMentions } from './text'

const SHA = 'a'.repeat(64)
const SHA2 = 'b'.repeat(64)
const media = (sha = SHA, ext = 'png') => `https://relay.example/media/${sha}.${ext}`

describe('inlineSegments', () => {
  it('parses bold, italic, code and links; everything else stays text', () => {
    const s = inlineSegments('a **b** *c* `d` [e](https://x.test/y) https://z.test/p.')
    expect(s.map((x) => x.type)).toEqual(['text', 'bold', 'text', 'italic', 'text', 'code', 'text', 'link', 'text', 'link', 'text'])
    expect(s[7]).toEqual({ type: 'link', text: 'e', href: 'https://x.test/y' })
    expect(s[9]).toEqual({ type: 'link', text: 'https://z.test/p', href: 'https://z.test/p' })
  })
  it('never interprets HTML or javascript: links', () => {
    const s = inlineSegments('<img src=x onerror=alert(1)> [x](javascript:alert(1))')
    expect(s).toEqual([{ type: 'text', text: '<img src=x onerror=alert(1)> [x](javascript:alert(1))' }])
  })
  it('preserves whitespace', () => {
    expect(inlineSegments('a\n\n  b')).toEqual([{ type: 'text', text: 'a\n\n  b' }])
  })
})

describe('withMentions', () => {
  it('marks @names, preferring longer known names', () => {
    const s = withMentions(inlineSegments('hi @Owner and @Big Bee, @other'), ['Owner', 'Big Bee'])
    const mentions = s.filter((x) => x.type === 'mention').map((x) => x.text)
    expect(mentions).toEqual(['@Owner', '@Big Bee', '@other'])
  })
  it('does not treat an email address as a mention', () => {
    const s = withMentions(inlineSegments('mail me@example.com'), ['example'])
    expect(s.some((x) => x.type === 'mention')).toBe(false)
  })
})

describe('screenshots', () => {
  it('accepts only relay media urls for the configured host', () => {
    expect(isRelayMedia(media(), 'relay.example')).toBe(true)
    expect(isRelayMedia(media(), 'other.example')).toBe(false)
    expect(isRelayMedia(media(), '')).toBe(true)
    expect(isRelayMedia(`http://relay.example/media/${SHA}.png`, 'relay.example')).toBe(false)
    expect(isRelayMedia('https://relay.example/media/short.png', 'relay.example')).toBe(false)
    expect(isRelayMedia('https://evil.test/a.png', 'relay.example')).toBe(false)
  })

  it('collects the images field, markdown images and bare urls, de-duplicated, in order', () => {
    const content = `look ![shot](${media(SHA2)}) and ${media(SHA)} again ${media(SHA2)} https://evil.test/x.png`
    expect(extractImages(content, [media(SHA)], 'relay.example')).toEqual([media(SHA), media(SHA2)])
  })

  it('finds jpg/gif/webp bare urls and ignores non-image links', () => {
    const c = `${media(SHA, 'jpg')} ${media(SHA2, 'webp')} https://relay.example/media/${SHA}.pdf`
    expect(extractImages(c, undefined, 'relay.example')).toEqual([media(SHA, 'jpg'), media(SHA2, 'webp')])
  })

  it('strips only the references that are shown as pictures', () => {
    const content = `before\n![shot](${media()})\nafter ${media(SHA2)}\n![ext](https://evil.test/a.png)`
    const shown = [media(), media(SHA2)]
    expect(stripImageRefs(content, shown)).toBe('before\n\nafter\n![ext](https://evil.test/a.png)')
    expect(stripImageRefs('same', [])).toBe('same')
  })

  it('sniffs image types from magic bytes', () => {
    expect(sniffImageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0]))).toBe('image/png')
    expect(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(sniffImageType(new Uint8Array([0x47, 0x49, 0x46, 0x38]))).toBe('image/gif')
    expect(sniffImageType(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe('image/webp')
    expect(sniffImageType(new Uint8Array([60, 104, 116, 109, 108]))).toBe('application/octet-stream')
  })
})

describe('appendMention', () => {
  it('adds a spaced @name', () => {
    expect(appendMention('', 'Bee')).toBe('@Bee ')
    expect(appendMention('hi', 'Bee')).toBe('hi @Bee ')
    expect(appendMention('hi ', 'Bee')).toBe('hi @Bee ')
  })
})

describe('enterSends', () => {
  const press = (over: Partial<KeyboardEvent> = {}) =>
    ({ key: 'Enter', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isComposing: false, keyCode: 13, ...over })
  it('sends on a bare Enter', () => expect(enterSends(press())).toBe(true))
  it('keeps the new line with Shift or another modifier', () => {
    for (const m of ['shiftKey', 'altKey', 'ctrlKey', 'metaKey'] as const) expect(enterSends(press({ [m]: true }))).toBe(false)
  })
  it('never sends while an input method is composing', () => {
    expect(enterSends(press({ isComposing: true }))).toBe(false)
    expect(enterSends(press({ keyCode: 229 }))).toBe(false)
  })
  it('ignores other keys', () => expect(enterSends(press({ key: 'a', keyCode: 65 }))).toBe(false))
})


describe('blocks', () => {
  it('finds a table between paragraphs', () => {
    const b = blocks('Results:\n\n| Model | Size |\n|---|---:|\n| Full | 18 GB |\n| 4-bit | 5 GB |\n\nDone.')
    expect(b).toEqual([
      { type: 'para', text: 'Results:' },
      { type: 'table', header: ['Model', 'Size'], align: [null, 'right'], rows: [['Full', '18 GB'], ['4-bit', '5 GB']] },
      { type: 'para', text: 'Done.' },
    ])
  })

  it('pads short rows and allows tables without outer pipes', () => {
    const b = blocks('a | b | c\n:-|:-:|-\n1 | 2')
    expect(b).toEqual([{ type: 'table', header: ['a', 'b', 'c'], align: ['left', 'center', null], rows: [['1', '2', '']] }])
  })

  it('leaves a pipe line without a rule as text', () => {
    expect(blocks('a | b\nnot a rule')).toEqual([{ type: 'para', text: 'a | b\nnot a rule' }])
  })

  it('groups bullet and numbered lists', () => {
    expect(blocks('Intro\n- one\n- **two**\n3. three\n4) four\nEnd')).toEqual([
      { type: 'para', text: 'Intro' },
      { type: 'list', ordered: false, start: 1, items: ['one', '**two**'] },
      { type: 'list', ordered: true, start: 3, items: ['three', 'four'] },
      { type: 'para', text: 'End' },
    ])
  })

  it('keeps escaped pipes inside cells', () => {
    expect(tableCells('| a \\| b | c |')).toEqual(['a | b', 'c'])
  })

  it('keeps ordinary text as one paragraph', () => {
    expect(blocks('a\n\n  b')).toEqual([{ type: 'para', text: 'a\n\n  b' }])
  })
})

describe('composeQuickPrompt', () => {
  const continuePrompt = COMPOSER_QUICK_PROMPTS[0].text
  const nextStepPrompt = COMPOSER_QUICK_PROMPTS[1].text

  it('appends the prompt after an existing mention with trailing space', () => {
    expect(composeQuickPrompt('@Ada ', ['Ada'], continuePrompt)).toBe('@Ada continue.')
    expect(composeQuickPrompt('@Ada ', ['Ada'], nextStepPrompt)).toBe(
      "@Ada what's the next step or is this thread ready to be settled?",
    )
  })

  it('adds missing mentions for selected recipients', () => {
    expect(composeQuickPrompt('', ['Ada'], continuePrompt)).toBe('@Ada continue.')
    expect(composeQuickPrompt('@Ada ', ['Ada', 'Bo'], continuePrompt)).toBe('@Ada @Bo continue.')
  })

  it('distinguishes prefix-matching recipient names', () => {
    expect(composeQuickPrompt('@Bo-2 ', ['Bo', 'Bo-2'], continuePrompt)).toBe('@Bo-2 @Bo continue.')
  })

  it('handles missing trailing space, newlines, and duplicate retries', () => {
    expect(composeQuickPrompt('@Ada', ['Ada'], continuePrompt)).toBe('@Ada continue.')
    expect(composeQuickPrompt('@Ada\n', ['Ada'], continuePrompt)).toBe('@Ada\ncontinue.')
    expect(composeQuickPrompt('@Ada continue.', ['Ada'], continuePrompt)).toBe('@Ada continue.')
  })
})

it('a draft that only names its recipients has nothing to keep', () => {
  expect(hasMessageContent('@Bee @Bee Two ', ['Bee', 'Bee Two'])).toBe(false)
  expect(hasMessageContent('@Bee @Bee Two go', ['Bee', 'Bee Two'])).toBe(true)
  expect(hasMessageContent('@Someone', ['Bee'])).toBe(true)
})


describe('threadLinkRootId', () => {
  const id = '0a'.repeat(32)

  it('parses https and hive2 thread links into a lowercase 64-hex root id', () => {
    expect(threadLinkRootId(`https://x.net.au/hive/thread/${id}`)).toBe(id)
    expect(threadLinkRootId(`https://x.net.au/hive/thread/${id}/`)).toBe(id)
    expect(threadLinkRootId(`https://x.net.au/hive/thread/${id}?utm_source=chat#top`)).toBe(id)
    expect(threadLinkRootId(`HTTPS://X.NET.AU/hive/thread/${id.toUpperCase()}`)).toBe(id)
    expect(threadLinkRootId(`hive2://thread/${id}`)).toBe(id)
    expect(threadLinkRootId(`hive2://thread/${id}/`)).toBe(id)
    expect(threadLinkRootId(`HIVE2://THREAD/${id.toUpperCase()}?from=chat`)).toBe(id)
  })

  it('rejects other hosts, schemes, short/long ids, extra paths and credentials', () => {
    for (const bad of [
      '',
      'not a url',
      'https://x.net.au/hive',
      'https://x.net.au/hive/thread/',
      `https://x.net.au/hive/thread/${id.slice(0, -1)}`,
      `https://x.net.au/hive/thread/${id}0`,
      `https://x.net.au/hive/thread/${id}/more`,
      `https://x.net.au/hive/thread/${id}//`,
      `https://x.net.au/hive/thread/..%2F${id.slice(3)}`,
      `https://x.net.au.example.com/hive/thread/${id}`,
      `https://x.net.au:8443/hive/thread/${id}`,
      `https://user@x.net.au/hive/thread/${id}`,
      `https://example.com/hive/thread/${id}`,
      `http://x.net.au/hive/thread/${id}`,
      'hive2://home',
      'hive2://new-thread?channel=general',
      'hive2://thread/',
      `hive2://thread/${id.slice(0, -1)}`,
      `hive2://thread/${id}/more`,
      'javascript:alert(1)',
    ]) {
      expect(threadLinkRootId(bad), bad).toBeNull()
    }
  })
})

describe('inlineSegments hive2 thread links', () => {
  const id = '0a'.repeat(32)

  it('linkifies bare and markdown hive2://thread/<64-hex> links and strips trailing punctuation', () => {
    const bare = inlineSegments(`See hive2://thread/${id}.`)
    expect(bare).toEqual([
      { type: 'text', text: 'See ' },
      { type: 'link', text: `hive2://thread/${id}`, href: `hive2://thread/${id}` },
      { type: 'text', text: '.' },
    ])
    const md = inlineSegments(`Open [that thread](hive2://thread/${id}) now`)
    expect(md).toEqual([
      { type: 'text', text: 'Open ' },
      { type: 'link', text: 'that thread', href: `hive2://thread/${id}` },
      { type: 'text', text: ' now' },
    ])
  })

  it('leaves non-thread or invalid hive2 links as plain text', () => {
    const s = inlineSegments(
      `hive2://home hive2://thread/short hive2://thread/${id}/more hive2://thread/${id}// hive2://thread/${id}0 hive2://thread/${id}xyz hive2://thread/${id}-extra [bad](hive2://thread/${id}xyz) [bad](hive2://thread/${id}/more)`,
    )
    expect(s.some((seg) => seg.type === 'link')).toBe(false)
  })

  it('linkifies parenthesized, trailing-slash, query, and question-mark-terminated hive2 links cleanly', () => {
    expect(inlineSegments(`Did you see hive2://thread/${id}?`)).toEqual([
      { type: 'text', text: 'Did you see ' },
      { type: 'link', text: `hive2://thread/${id}`, href: `hive2://thread/${id}` },
      { type: 'text', text: '?' },
    ])
    expect(inlineSegments(`(hive2://thread/${id})`)).toEqual([
      { type: 'text', text: '(' },
      { type: 'link', text: `hive2://thread/${id}`, href: `hive2://thread/${id}` },
      { type: 'text', text: ')' },
    ])
    expect(inlineSegments(`Check hive2://thread/${id}/?from=chat.`)).toEqual([
      { type: 'text', text: 'Check ' },
      { type: 'link', text: `hive2://thread/${id}/?from=chat`, href: `hive2://thread/${id}/?from=chat` },
      { type: 'text', text: '.' },
    ])
  })
})

describe('openMessageLink', () => {
  const id = '0a'.repeat(32)

  it('routes https and hive2 thread links in-app without calling openExternal', () => {
    const threads: string[] = []
    const external: string[] = []
    const actions = { openThread: (r: string) => threads.push(r), openExternal: (u: string) => external.push(u) }
    expect(openMessageLink(`https://x.net.au/hive/thread/${id}`, actions)).toBe('thread')
    expect(openMessageLink(`hive2://thread/${id.toUpperCase()}`, actions)).toBe('thread')
    expect(threads).toEqual([id, id])
    expect(external).toEqual([])
  })

  it('routes other http(s) links externally and ignores non-http schemes', () => {
    const threads: string[] = []
    const external: string[] = []
    const actions = { openThread: (r: string) => threads.push(r), openExternal: (u: string) => external.push(u) }
    expect(openMessageLink('https://example.test/docs', actions)).toBe('external')
    expect(openMessageLink('http://x.net.au/hive/thread/' + id, actions)).toBe('external')
    expect(openMessageLink('hive2://home', actions)).toBe('ignored')
    expect(openMessageLink('javascript:alert(1)', actions)).toBe('ignored')
    expect(threads).toEqual([])
    expect(external).toEqual(['https://example.test/docs', `http://x.net.au/hive/thread/${id}`])
  })
})

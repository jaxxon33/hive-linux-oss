import { describe, expect, it } from 'vitest'
import { linkedChannel, linkedMember, parseNewThreadLink } from './new-thread-link'
import type { Agent, Member, TriageChannel } from './types'

const key = (c: string) => c.repeat(64)
const channel = (channelId: string, channelName: string, channelType = 'stream') => ({ channelId, channelName, channelType }) as TriageChannel
const member = (pubkey: string, label: string | null) => ({ pubkey, label, role: 'bot', title: label ?? pubkey }) as Member

describe('new-thread links', () => {
  it('reads the project and agent', () => {
    expect(parseNewThreadLink(`hive2://new-thread?channel=general&agent=${key('a')}`)).toEqual({ channel: 'general', agent: key('a') })
    expect(parseNewThreadLink('HIVE2://New-Thread/?Channel=%23general&Agent=%40Ada%20Two')).toEqual({ channel: 'general', agent: 'Ada Two' })
    expect(parseNewThreadLink('hive2://new-thread?channel=general&agent=a+b')).toEqual({ channel: 'general', agent: 'a+b' })
    expect(parseNewThreadLink('hive2://new-thread?channel=general')).toEqual({ channel: 'general', agent: null })
  })

  it('ignores other links', () => {
    for (const link of ['', 'hive2://thread/abc', 'hive2://new-thread', 'hive2://new-thread?agent=Ada', 'hive2://new-thread?channel=%20',
      'hive2://new-thread/x?channel=general', 'hive2://new-threads?channel=general', 'https://new-thread?channel=general'])
      expect(parseNewThreadLink(link), link).toBeNull()
  })

  it('finds one project by name and never a DM', () => {
    const channels = [channel('1', 'general', 'dm'), channel('2', 'General'), channel('3', 'other')]
    expect(linkedChannel('general', channels)?.channelId).toBe('2')
    expect(linkedChannel('general', [...channels, channel('4', 'general')])?.channelId).toBe('4')
    expect(linkedChannel('GENERAL', [...channels, channel('4', 'general')])).toBeNull()
    expect(linkedChannel('missing', channels)).toBeNull()
  })

  it('finds a member by pubkey, label or directory name', () => {
    const members = [member(key('a'), 'Quill-Pro'), member(key('b'), null)]
    const agents = [{ pubkey: key('b'), name: 'ada', title: 'Ada' }] as Agent[]
    expect(linkedMember(key('A'), members, agents)).toBe(key('a'))
    expect(linkedMember('quill-pro', members, agents)).toBe(key('a'))
    expect(linkedMember('Ada', members, agents)).toBe(key('b'))
    expect(linkedMember('Pro', members, agents)).toBeNull()
    expect(linkedMember(key('c'), members, agents)).toBeNull()
    expect(linkedMember(null, members, agents)).toBeNull()
    expect(linkedMember('Twin', [member(key('a'), 'Twin'), member(key('b'), 'Twin')], [])).toBeNull()
  })
})

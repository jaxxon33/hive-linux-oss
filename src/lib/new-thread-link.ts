// `hive2://new-thread?channel=general&agent=<handle>`: another app opens a new
// thread in a project with one agent tagged. The same rules as Hive on iPhone
// (hive-apple NewThreadLink.swift). Only Android delivers these links so far.

import type { Agent, Member, TriageChannel } from './types'

export interface NewThreadRequest {
  /** Project name, without a leading `#`. */
  channel: string
  /** A member's name, slug or 64-character pubkey. Null opens the composer with nobody tagged. */
  agent: string | null
}

const clean = (raw: string | null | undefined, prefix: string) => {
  const text = (raw ?? '').trim()
  return (text.startsWith(prefix) ? text.slice(1).trim() : text) || null
}
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The new-thread request in `link`, or null when it is some other link. */
export function parseNewThreadLink(link: string): NewThreadRequest | null {
  // Not `new URL(link).host`: web views disagree on hosts in custom schemes.
  const match = /^hive2:\/\/new-thread\/?\?([^#]*)/i.exec(link.trim())
  if (!match) return null
  // A literal "+" stays a plus, as on iPhone.
  const items = [...new URLSearchParams(match[1].replace(/\+/g, '%2B'))]
  const value = (name: string) => items.find(([key]) => same(key, name))?.[1]
  const channel = clean(value('channel'), '#')
  return channel ? { channel, agent: clean(value('agent'), '@') } : null
}

/** The one project with this name; exact spelling wins over a different case. DMs are skipped. */
export function linkedChannel(name: string, channels: TriageChannel[]): TriageChannel | null {
  const projects = channels.filter((c) => c.channelType !== 'dm' && same(clean(c.channelName, '#') ?? '', name))
  const spelled = projects.filter((c) => clean(c.channelName, '#') === name)
  const found = spelled.length ? spelled : projects
  return found.length === 1 ? found[0] : null
}

/** The pubkey of the one member this handle names, or null. Two members with the same name match nobody. */
export function linkedMember(handle: string | null, members: Member[], agents: Agent[]): string | null {
  if (!handle) return null
  const names = members.map((member) => {
    const listed = agents.find((a) => same(a.pubkey, member.pubkey))
    return { pubkey: member.pubkey, aliases: [member.label, listed?.title, listed?.name, member.pubkey].filter((n) => !!n) as string[] }
  })
  const spelled = names.filter((n) => n.aliases.includes(handle))
  const found = spelled.length ? spelled : names.filter((n) => n.aliases.some((alias) => same(alias, handle)))
  return found.length === 1 ? found[0].pubkey : null
}

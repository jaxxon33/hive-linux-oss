export interface Person { pubkey: string; role: string; label: string | null; isAgent: boolean }
export interface Reaction { eventId: string; pubkey: string; emoji: string }
export interface ReactionSnapshot { items: Reaction[]; truncated: boolean }
export const REACTION_CHOICES = ['👍', '❤️', '🎉', '👀', '✅']
export function reactionGroups(items: Reaction[], eventId: string, me: string | null) {
  const groups = new Map<string, Set<string>>()
  for (const item of items) {
    if (item.eventId !== eventId || item.emoji === '💬') continue
    const emoji = item.emoji || '+'
    const people = groups.get(emoji) ?? new Set<string>()
    people.add(item.pubkey); groups.set(emoji, people)
  }
  return [...groups].map(([emoji, people]) => ({ emoji, count: people.size, mine: !!me && people.has(me) }))
}

/** People the owner can still add to a project, by name (Paul, 2026-11-20). */
export function addablePeople(people: Person[], roster: { pubkey: string }[], self: string | null): Person[] {
  const inProject = new Set(roster.map((m) => m.pubkey))
  return people
    .filter((p) => p.pubkey !== self && !inProject.has(p.pubkey))
    .sort((a, b) => (a.label ?? a.pubkey).localeCompare(b.label ?? b.pubkey, undefined, { sensitivity: 'base' }))
}

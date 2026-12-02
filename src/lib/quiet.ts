import { parse } from './dates'
import type { TriageChannel } from './types'

/** Projects with nothing for Paul and no activity for a week share one
 *  "Quiet" hex on home, so the active ones stay large (Paul, 2026-10-09;
 *  hive-apple QuietProjects). */
export const QUIET_IDLE_DAYS = 7

export function splitQuiet(
  channels: TriageChannel[],
  isQuiet: (c: TriageChannel) => boolean,
  now = Date.now(),
): { active: TriageChannel[]; quiet: TriageChannel[] } {
  const cutoff = now - QUIET_IDLE_DAYS * 86_400_000
  const active: TriageChannel[] = []
  const quiet: TriageChannel[] = []
  for (const c of channels) {
    const idle = (parse(c.lastAt) ?? -Infinity) < cutoff
    if (idle && isQuiet(c)) quiet.push(c)
    else active.push(c)
  }
  // One idle project is clearer as itself than behind a group.
  return quiet.length < 2 ? { active: channels, quiet: [] } : { active, quiet }
}

import { describe as group, expect, it } from 'vitest'
import {
  defaultSchedule, describe, draftFor, drifted, parseSchedule, resignDraft, resultLabel, routineMessage, scheduleLabel,
  splitMessage, summary, trigger, type Routine, type RoutineSchedule,
} from './routines'

const sched = (over: Partial<RoutineSchedule>): RoutineSchedule => ({ ...defaultSchedule(), timeZone: 'Australia/Melbourne', ...over })
const at = (iso: string) => new Date(iso)

function routine(over: Partial<Routine>): Routine {
  return {
    id: 'w1', name: 'Morning', ownerPubkey: 'ab', channelId: 'c1', channelName: 'ops', text: '@Sol go', cron: null,
    interval: null, description: null, enabled: true, editable: true, revision: 'r1', nextRunAt: null, updatedAt: null,
    lastRun: null, ...over,
  }
}

group('routine schedules', () => {
  it('turns Melbourne mornings into the previous UTC day and follows daylight saving', () => {
    const s = sched({ repeat: 'days', hour: 7, days: [1, 3, 5] })
    expect(trigger(s, at('2026-11-21T00:00:00Z')).cron).toBe('0 20 * * SUN,TUE,THU')
    expect(trigger(s, at('2026-06-21T00:00:00Z')).cron).toBe('0 21 * * SUN,TUE,THU')
    expect(trigger(sched({ repeat: 'daily', hour: 18, minute: 30 }), at('2026-11-21T00:00:00Z')).cron).toBe('30 7 * * *')
    expect(trigger(sched({ repeat: 'hours', everyHours: 6 }))).toEqual({ cron: null, interval: '6h' })
  })

  it('uses the offset of the next chosen day when a clock change comes first', () => {
    // Saved Friday 12 March 2027 (EST, UTC-5); clocks go forward Sunday 14 March.
    // Monday 7:00 am is then EDT (UTC-4) = 11:00 UTC, not 12:00 (8 am).
    const monday = sched({ repeat: 'days', hour: 7, days: [1], timeZone: 'America/New_York' })
    expect(trigger(monday, at('2027-03-12T15:00:00Z')).cron).toBe('0 11 * * MON')
    // Every day still uses tomorrow's offset (Saturday, still EST).
    expect(trigger(sched({ repeat: 'daily', hour: 7, timeZone: 'America/New_York' }), at('2027-03-12T15:00:00Z')).cron).toBe('0 12 * * *')
  })

  it('moves a western evening to the next UTC day', () => {
    const s = sched({ repeat: 'days', hour: 20, days: [6], timeZone: 'America/Los_Angeles' })
    expect(trigger(s, at('2026-12-01T00:00:00Z')).cron).toBe('0 4 * * SUN')
  })

  it('round-trips the description and ignores foreign text', () => {
    const s = sched({ repeat: 'days', hour: 7, minute: 15, days: [1, 2, 3, 4, 5] })
    expect(parseSchedule(describe(s))).toEqual(s)
    expect(summary(s).startsWith('Weekdays at ')).toBe(true)
    expect(parseSchedule(describe(sched({ repeat: 'hours', everyHours: 3 })))?.everyHours).toBe(3)
    for (const foreign of [null, '', 'Alert on P1', 'hive-routine v1 repeat=days tz=Nowhere/Zone at=07:00 days=MON',
      'hive-routine v1 repeat=days tz=UTC at=07:00 days=', 'hive-routine v1 repeat=hours every=0']) {
      expect(parseSchedule(foreign)).toBeNull()
    }
  })

  it('detects drift and re-signs with the current offset', () => {
    const r = routine({ cron: '0 21 * * *', description: describe(sched({ repeat: 'daily', hour: 7 })) })
    expect(drifted(r, at('2026-11-21T00:00:00Z'))).toBe(true)
    expect(drifted(r, at('2026-06-21T00:00:00Z'))).toBe(false)
    const fix = resignDraft(r, false, at('2026-11-21T00:00:00Z'))
    expect(fix).toMatchObject({ id: 'w1', channelId: 'c1', revision: 'r1', enabled: false, cron: '0 20 * * *', interval: null, text: '@Sol go' })
    expect(resignDraft(routine({ cron: '0 9 * * 1-5' }), true)).toBeNull()
    expect(scheduleLabel(routine({ cron: '0 9 * * 1-5' }))).toBe('Cron 0 9 * * 1-5 (UTC)')
    expect(resultLabel(r)).toBe('Not run yet')
    expect(resultLabel(routine({ lastRun: { status: 'completed', result: 'noReply', startedAt: null, error: null, messageId: null, replies: 0 } }))).toBe('No reply')
  })

  it('builds the message and splits it back by the longest member name', () => {
    expect(routineMessage('Sol', '  check prices \n')).toBe('@Sol check prices')
    const names = [{ pubkey: 'a', title: 'Will' }, { pubkey: 'b', title: 'Will Pfleger' }]
    expect(splitMessage('@Will Pfleger check it', names)).toEqual({ pubkey: 'b', task: 'check it' })
    expect(splitMessage('@Willow hi', names)).toBeNull()
    const d = draftFor({ id: 'w', channelId: 'c', revision: null, enabled: true }, 'n', '@Sol x', sched({ repeat: 'hours', everyHours: 2 }), null)
    expect(d).toMatchObject({ interval: '2h', cron: null, description: 'hive-routine v1 repeat=hours every=2' })
  })

  it('records the chosen agent so only its reply counts, and keeps it on pause', () => {
    const agent = 'C'.repeat(64)
    const s = sched({ repeat: 'days', hour: 7, days: [1] })
    const d = draftFor({ id: 'w', channelId: 'c', revision: null, enabled: true }, 'n', '@Sol x', s, agent)
    expect(d.description).toBe(`${describe(s)} agent=${'c'.repeat(64)}`)
    expect(parseSchedule(d.description)).toEqual(s)
    expect(draftFor({ id: 'w', channelId: 'c', revision: null, enabled: true }, 'n', '@Sol x', s, 'nope').description).toBe(describe(s))
    const paused = resignDraft(routine({ description: d.description, agentPubkey: 'c'.repeat(64) }), false)
    expect(paused?.description).toBe(d.description)
  })
})

// The one routine recipe Hive signs, re-checked before the owner's extension is
// asked (the same rules and text as src-tauri/src/routines.rs).
import type { RoutineDraft } from '../routines'
import { invalid } from './http'
import { hex64 } from './signer'

export const KIND_WORKFLOW = 30620
const MARKER = 'hive-routine v1 '
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

export const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)
const length = (value: string) => [...value].length
const control = /\p{Cc}/u

function validCron(cron: string): boolean {
  const [minute, hour, day, month, week, ...rest] = cron.split(' ')
  const below = (text: string | undefined, max: number) => /^(0|[1-9]\d?)$/.test(text ?? '') && Number(text) < max
  const picked = (week ?? '').split(',')
  return !rest.length && below(minute, 60) && below(hour, 24) && day === '*' && month === '*' &&
    (week === '*' || (picked.every(d => DAYS.includes(d)) && new Set(picked).size === picked.length))
}

const validInterval = (interval: string) => /^([1-9]|1\d|2[0-4])h$/.test(interval)

/** Names the agent, so the server knows which agent each run was sent to. */
function stepId(description: string): string {
  const agent = description.split(' ').find(part => part.startsWith('agent='))?.slice(6)
  return hex64(agent) ? `ask_${agent.slice(0, 60)}` : 'ask'
}

export function definition(draft: RoutineDraft): { tags: string[][]; yaml: string } {
  if (!uuid(draft.id) || !uuid(draft.channelId)) throw invalid('Invalid routine or project id.')
  if (draft.revision != null && !hex64(draft.revision)) throw invalid('Invalid routine revision. Refresh and try again.')
  const name = draft.name.trim()
  if (!name || length(name) > 100 || control.test(name)) throw invalid('Give the routine a name of up to 100 characters.')
  const text = draft.text.trim()
  if (!text.startsWith('@') || length(text) > 4100 || control.test(text.replaceAll('\n', ''))) {
    throw invalid('The routine must ask an agent (@Name) to do something, in up to 4,000 characters.')
  }
  const { description, cron, interval } = draft
  if (!description.startsWith(MARKER) || new TextEncoder().encode(description).length > 300 || control.test(description)) {
    throw invalid('Invalid routine schedule.')
  }
  let trigger: string
  if (cron != null && interval == null && validCron(cron)) trigger = `  cron: ${JSON.stringify(cron)}`
  else if (interval != null && cron == null && validInterval(interval)) trigger = `  interval: ${JSON.stringify(interval)}`
  else throw invalid('Invalid routine schedule.')
  const yaml = [
    `name: ${JSON.stringify(name)}`,
    `description: ${JSON.stringify(description)}`,
    `enabled: ${draft.enabled === true}`,
    'trigger:',
    '  on: schedule',
    trigger,
    'steps:',
    `  - id: ${stepId(description)}`,
    '    action: send_message',
    `    text: ${JSON.stringify(text)}`,
    '',
  ].join('\n')
  const tags = [['d', draft.id], ['h', draft.channelId]]
  if (draft.revision != null) tags.push(['expected-revision', draft.revision])
  return { tags, yaml }
}

export function deletion(owner: string, id: string): string[][] {
  if (!uuid(id) || !hex64(owner)) throw invalid('Invalid routine id.')
  return [['a', `${KIND_WORKFLOW}:${owner}:${id}`]]
}

// Shapes returned by hive-api (see the hive-api route documentation).

export type TriageStatus = 'needs_you' | 'in_flight' | 'snoozed' | 'settled'

export interface TriageCounts {
  decisions: number
  done: number
  unclassified: number
  waiting: number
  seedsDue: number
  suggestedSettles?: number | null
}

export interface StatusCounts {
  needs_you: number
  in_flight: number
  snoozed: number
  settled: number
}

export interface TriageChannel {
  channelId: string
  channelName: string
  channelType: string
  status: TriageStatus
  counts: StatusCounts
  lastAt: string
}

export interface Waiting {
  since: string
  due: string
  overdue: boolean
  source: string
}

export interface Proposal {
  id: string
  verdict: string
  reason: string
  stale: boolean
  /** An agent's question or review still waits on the owner: settling is not offered. */
  blocked?: boolean
}

export interface TriageThread {
  rootId: string
  channelId: string
  channelName: string
  channelType: string
  rootAt: string
  rootSnippet: string
  /** Short title from the Hive server (gx10); absent until it is written. */
  title?: string | null
  lastId: string
  lastAt: string
  lastLabel: string
  lastSnippet: string
  status: TriageStatus
  reportKind?: string | null
  count: number
  followUp?: string | null
  waiting?: Waiting | null
  snoozeUntil?: string | null
  proposal?: Proposal | null
}

export interface TriagePayload {
  revision: number
  generatedAt: string
  needsYou: number
  counts: TriageCounts
  threads: TriageThread[]
  channels: TriageChannel[]
}

import type { RoutineSchedule } from './routines'

export interface ChoiceQuestion {
  prompt: string | null
  options: string[]
  multiple: boolean
}

export interface ParsedChoices {
  questions: ChoiceQuestion[]
  answered: boolean
}

export type ProgressState = 'inProgress' | 'question' | 'review' | 'done'

export type ApprovalDecision = 'approved' | 'denied'

export interface ParsedRoutineProposal {
  name: string
  schedule: RoutineSchedule
  /** The `agent=` key from the `Every:` line, lowercased. */
  agentPubkey: string
  task: string
  routineId?: string | null
  problem?: string | null
  created: boolean
}

export interface ParsedApproval {
  action: string
  decision: ApprovalDecision | null
  superseded: boolean
  routine?: ParsedRoutineProposal | null
}

export interface ParsedProgressCard {
  agent: string
  /** Event IDs from `events`, oldest first; never empty. */
  replyIds: string[]
  state: ProgressState
  approval?: ParsedApproval | null
}

export type ParsedThreadItem =
  | { kind: 'message'; eventId: string }
  | { kind: 'card'; card: ParsedProgressCard }

export interface ThreadEvent {
  id: string
  /** Author identity; hive-api always sends it. */
  pubkey?: string
  /** The signed reply's parent, resolved by the relay. */
  replyTo?: string | null
  label: string
  createdAt: string
  content: string
  mentionsOwner: boolean
  /** Image URLs from imeta tags; absent when empty. */
  images?: string[]
  /** Parsed `Choices:` questions from hive-api, when present. */
  choices?: ParsedChoices | null
}

export interface ThreadRead {
  ownerPubkey?: string | null
  events: ThreadEvent[]
  total?: number | null
  truncated?: boolean | null
  /** The server centered this page on a search hit older than the newest page. */
  anchored?: boolean | null
  /** Events grouped into messages and progress cards by hive-api. */
  items?: ParsedThreadItem[] | null
}

export interface SearchHit {
  eventId: string
  rootId: string
  channelId: string
  channelName: string
  label: string
  createdAt: string
  snippet: string
}

export interface SearchResults {
  items: SearchHit[]
}

export type SnoozePreset = '1h' | 'tomorrow' | 'monday'

export interface UsageMetric {
  label: string
  value: number
  unit: string
  resetsAt?: string | null
  startsAt?: string | null
  windowSeconds?: number | null
}

export interface UsageProvider {
  id: string
  label: string
  status: string
  scope: string
  note: string
  metrics: UsageMetric[]
}

export interface UsagePayload {
  refreshedAt: string
  cacheSeconds: number
  providers: UsageProvider[]
}

/** One agent's quota pool, from GET /api/agent-tiles. */
export interface AgentQuota {
  pubkey: string
  pool: string
  poolTitle: string
  free: boolean
  left: number | null
  blocked: boolean
  resetsAt: string | null
  /** Length of the window `left` reads; drives the pace tick. Older servers omit it. */
  windowSeconds?: number | null
  small: boolean
}

export interface AgentTilesPayload {
  agents: AgentQuota[]
  /** The owner's messages from the last 30 days that tag each pubkey. */
  uses: Record<string, number>
}

export interface Gx10Activity {
  ok: boolean
  cpuPercent?: number | null
  gpuPercent?: number | null
  collectedAt?: string | null
  stale: boolean
  error?: string | null
}

export interface Member {
  pubkey: string
  role: string
  label: string | null
  title: string
}

export interface Agent {
  name?: string | null
  restartable?: boolean
  unit?: string | null
  pubkey: string
  title: string
}

export interface ChatConfig {
  ownerPubkey: string
  nip98EventsUrl: string
  relayUrl: string
  mediaHost: string
  /** The "Core team" New Project offers as one pick (hive-api HIVE_CORE_AGENTS). */
  coreAgents?: string[]
  /** The owner set up a quota feed (hive-api HIVE_USAGE_SOURCE_URL). Only `true` shows quotas. */
  usageConfigured?: boolean
}

export interface Attachment {
  name: string
  url: string
  sha256: string
  size: number
  type: string
}

export interface Draft {
  attachments: Attachment[]
  text: string
  recipients: string[]
  pending: unknown | null
}

export interface ProjectDraft {
  channelId: string
  name: string
  about: string
  visibility: 'private' | 'open'
  selected: string[]
  created: boolean
  added: string[]
  event: unknown | null
}

export interface AppError {
  kind: string
  message: string
}

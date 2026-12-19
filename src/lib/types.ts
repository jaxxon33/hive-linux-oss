// Shapes returned by hive-api. The inbox, thread and agent-tile types come from
// its published description through `npm run api-types` (see README.md); the
// rest are written by hand.
import type { components } from './api.gen'

type Api = components['schemas']

/** The server fields this app reads; `MayLack` ones can be missing on an older server. */
type Read<T, Has extends keyof T, MayLack extends keyof T = never> = Pick<T, Has> & {
  [K in MayLack]?: T[K] | null
}

export type TriageStatus = Api['TriageStatus']
export type TriageCounts = Read<
  Api['TriageCounts'],
  'decisions' | 'done' | 'unclassified' | 'waiting' | 'seedsDue',
  'suggestedSettles'
>
export type StatusCounts = Api['StatusCounts']
export type TriageChannel = Read<
  Api['TriageChannel'],
  'channelId' | 'channelName' | 'channelType' | 'status' | 'counts' | 'lastAt'
>
export type Waiting = Api['Waiting']
/** `blocked`: an agent's question or review still waits on the owner, so settling is not offered. */
export type Proposal = Read<Api['ThreadProposal'], 'id' | 'verdict' | 'reason' | 'stale', 'blocked'>

/** `title` is absent until the server has written one. */
export type TriageThread = Read<
  Api['TriageThread'],
  | 'rootId'
  | 'channelId'
  | 'channelName'
  | 'channelType'
  | 'rootAt'
  | 'rootSnippet'
  | 'lastId'
  | 'lastAt'
  | 'lastLabel'
  | 'lastSnippet'
  | 'status'
  | 'count',
  'title' | 'reportKind' | 'followUp' | 'waiting' | 'snoozeUntil'
> & { proposal?: Proposal | null }

export type TriagePayload = Read<Api['TriagePayload'], 'revision' | 'generatedAt' | 'needsYou'> & {
  counts: TriageCounts
  threads: TriageThread[]
  channels: TriageChannel[]
}

export type ChoiceQuestion = Api['ChoiceQuestion']
export type ParsedChoices = Api['ParsedChoices']
export type ProgressState = Api['ProgressState']
export type ApprovalDecision = Api['ApprovalDecision']
export type ParsedRoutineProposal = Api['ParsedRoutineProposal']
export type ParsedApproval = Api['ParsedApproval']
export type ParsedProgressCard = Api['ParsedProgressCard']
export type ParsedThreadItem = Api['ThreadItem']

export type ThreadEvent = Read<
  Api['ThreadEvent'],
  'id' | 'label' | 'createdAt' | 'content' | 'mentionsOwner',
  'pubkey' | 'replyTo' | 'choices'
> &
  Partial<Pick<Api['ThreadEvent'], 'images'>>

/** `anchored`: the server centered this page on a search hit older than the newest page. */
export type ThreadRead = Read<Api['ThreadRead'], never, 'ownerPubkey' | 'total' | 'truncated' | 'anchored' | 'items'> & {
  events: ThreadEvent[]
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

/** One agent's quota pool. `windowSeconds` drives the pace tick; older servers omit it. */
export type AgentQuota = Read<Api['AgentQuota'], Exclude<keyof Api['AgentQuota'], 'windowSeconds'>, 'windowSeconds'>
export type AgentTilesPayload = Read<Api['AgentTiles'], 'uses'> & { agents: AgentQuota[] }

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

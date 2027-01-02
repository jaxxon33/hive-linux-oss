// The only bridge to Rust. Every call is a Tauri command; the webview never makes
// network requests and never sees keys, tokens or authorization headers.
import type { Person, ReactionSnapshot } from './tools'
import type { JobsSnapshot } from './jobs'
import type { Routine, RoutineDraft } from './routines'
import type { DesktopFrame, DesktopHttp } from './desktop'
import type { DisplaysHttp } from './displays'
import type { WorkingActivity, ChangeSnapshot } from './working'
import type { DriveVideo } from './drive'
import { invoke } from '@tauri-apps/api/core'
import type {
  Agent,
  AgentTilesPayload,
  ChatConfig,
  Draft,
  Gx10Activity,
  Member,
  ProjectDraft,
  SearchResults,
  ThreadRead,
  TriagePayload,
  UsagePayload,
} from './types'

export class ApiError extends Error {
  kind: string
  constructor(kind: string, message: string) {
    super(message)
    this.kind = kind
  }
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args)
  } catch (e) {
    if (e && typeof e === 'object' && 'message' in e) {
      const err = e as { kind?: string; message: string }
      throw new ApiError(err.kind ?? 'error', err.message)
    }
    throw new ApiError('error', String(e))
  }
}

export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export interface SigningStatus {
  saved: boolean
  pubkey: string | null
}

export interface DeviceStatus {
  id?: string | null
  paired: boolean
  scope?: 'view' | 'triage' | null
  label?: string | null
}

export interface PairingStart {
  userCode: string
  deviceCode: string
  expiresAt: string
}

export interface PairingPoll {
  status: string
  scope?: string | null
  label?: string | null
}

export interface PairedDevice {
  id: string
  label: string
  scope: string
  createdAt: string
  desktopView?: boolean
  desktopStop?: boolean
  /** May show things on TVs. Absent on servers without displays. */
  displays?: boolean
}

export interface Pending {
  label: string
  expiresAt: string
}

export interface SetupStatus {
  claimed: boolean; ownerSource?: string; installPubkey: string | null; owner: string | null; release: string | null;
  version: { version: string; commit: string };
  capabilities: { bootstrap: string[]; hosted: { available: boolean; capabilities?: string[]; providerKinds?: string[] } };
}
export interface HostedAgent { id: string; name: string; pubkey: string; state: string; desired: string; lastError?: string; instructions: string; providerId: string; model: string }
export interface SignInCheck { signedIn: boolean; models: string[]; error: string | null; checkedAt: string }
export interface HostedProvider { id: string; kind: string; baseUrl?: string; hasKey: boolean; subscription?: string | null; signIn?: SignInCheck | null }

export interface ServerReview { server: string; previous: SetupStatus | null; current: SetupStatus }
export const api = {
  serverReview: (url: string) => call<ServerReview>('server_review', {url}),
  trustReplacement: (url: string, expected: SetupStatus) => call('server_trust_replacement', {url, expected}),
  hostedAddToProject: (id: string, channel: string) => call('hosted_add_to_project', { id, channel }),
  setupStatus: () => call<SetupStatus>('setup_status'),
  setupImport: (nsec: string) => call<SigningStatus>('setup_import', { nsec }),
  setupGenerate: () => call<SigningStatus>('setup_generate'),
  setupRecovery: () => call<string>('setup_recovery'),
  setupClaim: (code: string, label: string) => call('setup_claim', { code, label }),
  setupPairOwner: (label: string) => call('setup_pair_owner', { label }),
  hosted: <T>(method: string, path: string, body: unknown = null) => call<T>('hosted_request', { method, path, body }),
  authorizeAgent: (id: string) => call<HostedAgent>('hosted_authorize', { id }),
  changes: (cursor: string) => call<ChangeSnapshot>('api_changes', { cursor }),
  appInfo: () => call<{ version: string; commit: string }>('app_info'),
  getServer: () => call<string>('config_get'),
  setServer: (url: string) => call<string>('config_set_server', { url }),

  triage: () => call<TriagePayload>('api_triage'),
  thread: (root: string, focus?: string) =>
    call<ThreadRead>('api_thread', focus ? { root, focus } : { root }),
  search: (query: string, rootId?: string | null) =>
    call<SearchResults>('api_search', { query, root: rootId ?? null }),
  working: () => call<WorkingActivity>('api_working'),
  usage: () => call<UsagePayload>('api_usage'),
  agentTiles: () => call<AgentTilesPayload>('api_agent_tiles'),
  gx10: () => call<Gx10Activity>('api_gx10'),
  version: () => call<{ version: string; commit: string }>('api_version'),
  chatConfig: () => call<ChatConfig>('api_chat_config'),
  members: (channelId: string) => call<Member[]>('api_members', { channelId }),
  canvas: (channelId: string) => call<{content: string | null; updatedAt: string | null}>('api_canvas', {channelId}),
  reactions: (root: string) => call<ReactionSnapshot>('api_reactions', {root}),
  people: () => call<{members: Person[]}>('api_people'),
  agentRestart: (name: string) => call<{restarted: boolean; name: string; unit: string}>('agent_restart', {name}),
  react: (root: string, eventId: string, author: string, emoji: string) => call<ReactionSnapshot>('reaction_add', {root, eventId, author, emoji}),
  dmOpen: (participants: string[]) => call<string>('dm_open', {participants}),
  memberChange: (channelId: string, pubkey: string, add: boolean) => call<Member[]>('member_change', {channelId, pubkey, add}),
  agents: () => call<Agent[]>('api_agents'),
  /** Raw image bytes, fetched by Rust with the owner's NIP-98. */
  media: (root: string, url: string, thumb: boolean) => call<ArrayBuffer>('api_media', { root, url, thumb }),
  /** Where the photo went; on Android, its file name for `phone().savePhoto`. */
  mediaSave: (root: string, url: string) => call<string>('media_save', { root, url }),
  /** A Drive video linked in the thread, if hive-api can play it. */
  driveVideo: (root: string, url: string) => call<DriveVideo>('drive_video', { root, url }),
  /** The Drive video's preview picture bytes. */
  drivePoster: (root: string, url: string) => call<ArrayBuffer>('drive_poster', { root, url }),

  triageAction: (body: Record<string, unknown>) => call<Record<string, unknown>>('triage_action', { body }),

  deviceStatus: () => call<DeviceStatus>('device_status'),
  pairingStart: (label: string) => call<PairingStart>('pairing_start', { label }),
  pairingPoll: (deviceCode: string) => call<PairingPoll>('pairing_poll', { deviceCode }),
  unpairLocal: () => call<void>('unpair_local'),
  /** Opaque saved-inbox key from the Rust layer; null when this device is not paired. */
  inboxCacheKey: () => call<string | null>('inbox_cache_key'),

  devicesPreview: (code: string) => call<{ pending: Pending }>('devices_preview', { code }),
  devicesList: () => call<{ devices: PairedDevice[] }>('devices_list'),
  devicesApprove: (code: string, scope: string, desktopView: boolean, desktopStop: boolean) =>
    call<{ approved: boolean; label: string }>('devices_approve', { code, scope, desktopView, desktopStop }),
  devicesSetDesktop: (id: string, desktopView: boolean, desktopStop: boolean) =>
    call<{ updated: boolean }>('devices_set_desktop', { id, desktopView, desktopStop }),
  devicesSetDisplays: (id: string, allowed: boolean) => call<void>('devices_set_displays', { id, allowed }),
  devicesRevoke: (id: string) => call<{ revoked: boolean }>('devices_revoke', { id }),
  jobs: () => call<JobsSnapshot>('api_jobs'),
  /** null when the server predates routines. */
  routines: () => call<Routine[] | null>('api_routines'),
  routineSave: (draft: RoutineDraft) => call<void>('routine_save', { draft }),
  routineDelete: (id: string) => call<void>('routine_delete', { id }),
  /** Routines from chat: exact lookup, at most one create, then the Approved reply, on one connection. */
  routineFromCard: (expectedServer: string, draft: RoutineDraft, channelId: string, rootId: string | null, content: string,
    recipients: string[], requestId: string) =>
    call<{ status: 'sent' | 'already_delivered'; eventId: string }>('routine_from_card',
      { expectedServer, draft, channelId, rootId, content, recipients, requestId }),
  jobEnabled: (id: string, enabled: boolean) => call<{ok: boolean; id: string; enabled: boolean}>('job_enabled', { id, enabled }),
  displays: () => call<DisplaysHttp>('displays_list'),
  /** Use a display: show an item, stop it, or turn the TV off. */
  displaysAct: (id: string, action: 'show' | 'stop' | 'off', body: Record<string, unknown>) =>
    call<void>('displays_act', { id, action, body }),
  /** Change the list. Always signed by the owner. */
  displaysManage: (id: string | null, action: 'add' | 'rename' | 'remove', body: Record<string, unknown>) =>
    call<void>('displays_manage', { id, action, body }),
  desktopStatus: () => call<DesktopHttp>('desktop_status'),
  desktopFrame: () => call<DesktopFrame>('desktop_frame'),
  desktopStop: () => call<DesktopHttp>('desktop_stop'),
  desktopResume: (epoch: string, gen: number) => call<DesktopHttp>('desktop_resume', { epoch, gen }),
  desktopSecureControl: () => call<string>('desktop_secure_control'),

  signingStatus: () => call<SigningStatus>('signing_status'),
  signingSave: (nsec: string) => call<SigningStatus>('signing_save', { nsec }),
  signingRemove: () => call<SigningStatus>('signing_remove'),

  attachmentCheckIdentity: () => call<void>('attachment_check_identity'),
  attachmentUpload: (channelId: string, rootId: string | null, name: string, bytes: number[]) =>
    call<Draft>('attachment_upload', { channelId, rootId, name, bytes }),
  attachmentRemove: (channelId: string, rootId: string | null, index: number) =>
    call<Draft>('attachment_remove', { channelId, rootId, index }),

  draftGet: (channelId: string, rootId: string | null) => call<Draft>('draft_get', { channelId, rootId }),
  draftSave: (channelId: string, rootId: string | null, text: string, recipients: string[]) =>
    call<void>('draft_save', { channelId, rootId, text, recipients }),
  draftClearPending: (channelId: string, rootId: string | null) => call<Draft>('draft_clear_pending', { channelId, rootId }),
  /** Answers signed for a question but not confirmed, by question id. */
  pendingAnswers: (channelId: string, rootId: string) => call<Record<string, string>>('pending_answers', { channelId, rootId }),
  sendMessage: (channelId: string, rootId: string | null, content: string, recipients: string[], requestId?: string | null) =>
    call<{ status: 'sent' | 'already_delivered'; eventId: string }>('send_message', { channelId, rootId, content, recipients, requestId: requestId ?? null }),

  projectDraftGet: () => call<ProjectDraft>('project_draft_get'),
  projectDraftUpdate: (name: string, about: string, visibility: string, selected: string[]) =>
    call<ProjectDraft>('project_draft_update', { name, about, visibility, selected }),
  projectDraftDiscard: () => call<void>('project_draft_discard'),
  projectCreate: () => call<{ channelId: string; completed: boolean }>('project_create'),
}

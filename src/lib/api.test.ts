import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockInvoke = vi.hoisted(() => vi.fn())

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mockInvoke,
}))

import { api, ApiError, errorMessage } from './api'

const CHANNEL = '11111111-1111-4111-8111-111111111111'
const ROOT = '1'.repeat(64)
const FOCUS = '2'.repeat(64)
const PUBKEY = 'a'.repeat(64)

beforeEach(() => {
  mockInvoke.mockReset().mockResolvedValue({ ok: true })
})

describe('api bridge wrapper and error normalization', () => {
  it('normalizes structured errors and raw rejections into ApiError', async () => {
    mockInvoke.mockRejectedValueOnce({ kind: 'auth_rejected', message: 'Sign in again' })
    await expect(api.triage()).rejects.toMatchObject({
      name: 'Error',
      kind: 'auth_rejected',
      message: 'Sign in again',
    })

    mockInvoke.mockRejectedValueOnce({ message: 'No kind field' })
    await expect(api.working()).rejects.toMatchObject({ kind: 'error', message: 'No kind field' })

    mockInvoke.mockRejectedValueOnce('plain failure')
    await expect(api.usage()).rejects.toEqual(new ApiError('error', 'plain failure'))

    expect(errorMessage(new ApiError('http', 'Server down'))).toBe('Server down')
    expect(errorMessage('raw text')).toBe('raw text')
  })

  it('forwards core read, triage, messaging, desktop, display, routine, and project commands', async () => {
    await api.appInfo()
    expect(mockInvoke).toHaveBeenLastCalledWith('app_info', undefined)

    await api.getServer()
    expect(mockInvoke).toHaveBeenLastCalledWith('config_get', undefined)

    await api.setServer('https://hive.example')
    expect(mockInvoke).toHaveBeenLastCalledWith('config_set_server', { url: 'https://hive.example' })

    await api.thread(ROOT)
    expect(mockInvoke).toHaveBeenLastCalledWith('api_thread', { root: ROOT })

    await api.thread(ROOT, FOCUS)
    expect(mockInvoke).toHaveBeenLastCalledWith('api_thread', { root: ROOT, focus: FOCUS })

    await api.search('deploy')
    expect(mockInvoke).toHaveBeenLastCalledWith('api_search', { query: 'deploy', root: null })

    await api.search('deploy', ROOT)
    expect(mockInvoke).toHaveBeenLastCalledWith('api_search', { query: 'deploy', root: ROOT })

    await api.changes('c1')
    expect(mockInvoke).toHaveBeenLastCalledWith('api_changes', { cursor: 'c1' })

    await api.sendMessage(CHANNEL, ROOT, 'Hello', [PUBKEY])
    expect(mockInvoke).toHaveBeenLastCalledWith('send_message', {
      channelId: CHANNEL,
      rootId: ROOT,
      content: 'Hello',
      recipients: [PUBKEY],
      requestId: null,
    })

    await api.sendMessage(CHANNEL, ROOT, 'Yes', [PUBKEY], FOCUS)
    expect(mockInvoke).toHaveBeenLastCalledWith('send_message', {
      channelId: CHANNEL,
      rootId: ROOT,
      content: 'Yes',
      recipients: [PUBKEY],
      requestId: FOCUS,
    })

    await api.draftGet(CHANNEL, null)
    expect(mockInvoke).toHaveBeenLastCalledWith('draft_get', { channelId: CHANNEL, rootId: null })

    await api.draftSave(CHANNEL, ROOT, 'text', [PUBKEY])
    expect(mockInvoke).toHaveBeenLastCalledWith('draft_save', {
      channelId: CHANNEL,
      rootId: ROOT,
      text: 'text',
      recipients: [PUBKEY],
    })

    await api.draftClearPending(CHANNEL, ROOT)
    expect(mockInvoke).toHaveBeenLastCalledWith('draft_clear_pending', { channelId: CHANNEL, rootId: ROOT })

    await api.pendingAnswers(CHANNEL, ROOT)
    expect(mockInvoke).toHaveBeenLastCalledWith('pending_answers', { channelId: CHANNEL, rootId: ROOT })

    await api.attachmentUpload(CHANNEL, ROOT, 'pic.png', [1, 2])
    expect(mockInvoke).toHaveBeenLastCalledWith('attachment_upload', {
      channelId: CHANNEL,
      rootId: ROOT,
      name: 'pic.png',
      bytes: [1, 2],
    })

    await api.attachmentRemove(CHANNEL, ROOT, 0)
    expect(mockInvoke).toHaveBeenLastCalledWith('attachment_remove', {
      channelId: CHANNEL,
      rootId: ROOT,
      index: 0,
    })

    await api.projectDraftGet()
    expect(mockInvoke).toHaveBeenLastCalledWith('project_draft_get', undefined)

    await api.projectDraftUpdate('Ops', 'Notes', 'private', [PUBKEY])
    expect(mockInvoke).toHaveBeenLastCalledWith('project_draft_update', {
      name: 'Ops',
      about: 'Notes',
      visibility: 'private',
      selected: [PUBKEY],
    })

    await api.projectDraftDiscard()
    expect(mockInvoke).toHaveBeenLastCalledWith('project_draft_discard', undefined)

    await api.projectCreate()
    expect(mockInvoke).toHaveBeenLastCalledWith('project_create', undefined)

    await api.routines()
    expect(mockInvoke).toHaveBeenLastCalledWith('api_routines', undefined)

    await api.routineDelete(CHANNEL)
    expect(mockInvoke).toHaveBeenLastCalledWith('routine_delete', { id: CHANNEL })

    await api.jobEnabled('nightly-job', false)
    expect(mockInvoke).toHaveBeenLastCalledWith('job_enabled', { id: 'nightly-job', enabled: false })

    await api.desktopStatus()
    expect(mockInvoke).toHaveBeenLastCalledWith('desktop_status', undefined)

    await api.desktopResume('ep1', 3)
    expect(mockInvoke).toHaveBeenLastCalledWith('desktop_resume', { epoch: 'ep1', gen: 3 })

    await api.displays()
    expect(mockInvoke).toHaveBeenLastCalledWith('displays_list', undefined)

    await api.setupStatus()
    expect(mockInvoke).toHaveBeenLastCalledWith('setup_status', undefined)

    await api.hosted('GET', '/api/hosted/agents')
    expect(mockInvoke).toHaveBeenLastCalledWith('hosted_request', {
      method: 'GET',
      path: '/api/hosted/agents',
      body: null,
    })
  })
})

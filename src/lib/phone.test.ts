import { afterEach, expect, it, vi } from 'vitest'
import { clearNotificationsIfZero, needsYouSnapshot, notificationState, notificationText, phone, trackSend } from './phone'

afterEach(() => vi.unstubAllGlobals())

it('does nothing outside the Android app', () => {
  expect(phone()).toBeNull()
  expect(notificationState()).toBeNull()
  const send = trackSend('reply', null)
  send.sending()
  send.ended()
})

it('reports each step of one send under one id', () => {
  const send = vi.fn()
  vi.stubGlobal('__hivePhone', { send })
  const first = trackSend('choice', 'root')
  first.left()
  trackSend('reply', null).failed()
  const [begin, left, other, failed] = send.mock.calls
  expect([begin[0], begin[2], begin[3]]).toEqual(['begin', 'choice', 'root'])
  expect(left.slice(0, 2)).toEqual(['left', begin[1]])
  expect(other[3]).toBe('')
  expect(failed.slice(0, 2)).toEqual(['failed', other[1]])
  expect(other[1]).not.toBe(begin[1])
})

it('explains the notification state', () => {
  vi.stubGlobal('__hivePhone', { notifications: () => '{"on":true,"allowed":false}' })
  expect(notificationText(notificationState()!, true)).toMatch(/^Blocked by Android/)
  expect(notificationText(notificationState()!, false)).toMatch(/^Connect to Buzz first/)
  expect(notificationText({ on: false, allowed: true }, true)).toMatch(/^Off/)
  expect(notificationText({ on: true, allowed: true }, true)).toMatch(/^Allowed/)
})

it('hands the widget only the threads that need you', () => {
  const thread = { rootId: 'a', channelId: 'c', channelName: 'x', channelType: 'stream', rootAt: '', rootSnippet: 'Start', lastId: 'l',
    lastAt: '2026-01-01T00:00:00Z', lastLabel: 'Bee', lastSnippet: 'Ready?', status: 'needs_you', count: 2 } as const
  const payload = { revision: 1, generatedAt: '', needsYou: 1, counts: {} as never, channels: [], threads: [thread, { ...thread, rootId: 'b', status: 'snoozed' as const }] }
  expect(JSON.parse(needsYouSnapshot(payload, 5))).toEqual({ fetchedAt: 5, threads: [{ rootId: 'a', channelId: 'c', status: 'needs_you', title: 'Start',
    lastLabel: 'Bee', lastSnippet: 'Ready?', lastAt: '2026-01-01T00:00:00Z', reportKind: null, waiting: null }] })
})

it('clears Android notifications only when nothing needs you', () => {
  clearNotificationsIfZero(0)
  vi.stubGlobal('__hivePhone', {})
  clearNotificationsIfZero(0)
  const clearNotifications = vi.fn()
  vi.stubGlobal('__hivePhone', { clearNotifications })
  clearNotificationsIfZero(2)
  clearNotificationsIfZero(1)
  expect(clearNotifications).not.toHaveBeenCalled()
  clearNotificationsIfZero(0)
  expect(clearNotifications).toHaveBeenCalledTimes(1)
})

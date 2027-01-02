// What the Android app can do that a web page cannot (HivePhone.kt). Null
// everywhere else, so the Linux and browser versions simply lack these extras.
import type { TriagePayload } from './types'

interface PhoneBridge {
  send(step: string, id: string, kind: string, rootId: string): void
  setViewing(rootId: string): void
  notifications(): string
  setNotifications(on: boolean): void
  openNotificationSettings(): void
  /** Clear inbox notifications and their launcher badge when nothing needs you. */
  clearNotifications(): void
  /** What the owner calls this phone, or its model. */
  deviceName(): string
  /** This phone was just approved: ask to notify, and register for notifications now. */
  paired(): void
  needsYou(json: string): void
  /** Colour Android's own bars like the page. */
  setDark(dark: boolean): void
  copy(text: string): void
  savePhoto(name: string): string
  sharePhoto(name: string): boolean
}

export const phone = (): PhoneBridge | null =>
  (globalThis as unknown as { __hivePhone?: PhoneBridge }).__hivePhone ?? null

export type SendKind = 'reply' | 'choice' | 'approval'

/** Follows one send, so Android can say "Message not sent" if the owner leaves too soon (SendNudge.kt). */
export function trackSend(kind: SendKind, rootId: string | null) {
  const id = crypto.randomUUID()
  const step = (name: string) => phone()?.send(name, id, kind, rootId ?? '')
  step('begin')
  return {
    /** Handed to the network: it may finish after the app is left. */
    sending: () => step('sending'),
    /** Cancelled because the app was left. */
    left: () => step('left'),
    /** Sent, or cancelled by the owner. */
    ended: () => step('ended'),
    failed: () => step('failed'),
  }
}

export interface NotificationState {
  /** The switch in Hive's Settings. */
  on: boolean
  /** Android lets Hive notify. */
  allowed: boolean
}

export function notificationState(): NotificationState | null {
  try {
    return JSON.parse(phone()?.notifications() ?? 'null')
  } catch {
    return null
  }
}

export function notificationText({ on, allowed }: NotificationState, paired: boolean): string {
  if (!on) return "Off. You won't be told when a new reply needs you."
  // Android has not been asked yet, so "blocked" would be wrong.
  if (!paired) return 'Connect to Buzz first. Android then asks whether Hive may notify you.'
  return allowed
    ? "Allowed. You'll be told when a new reply needs you."
    : 'Blocked by Android. Open the phone settings and allow notifications for Hive 2.'
}

/** Clear the Android notification tray and launcher badge once nothing needs you. */
export function clearNotificationsIfZero(needsYou: number): void {
  if (needsYou === 0) phone()?.clearNotifications?.()
}

/** What the home-screen widget needs from the inbox: only the threads that need the owner. */
export function needsYouSnapshot(payload: TriagePayload, now: number): string {
  return JSON.stringify({
    fetchedAt: now,
    threads: payload.threads.filter((t) => t.status === 'needs_you').map((t) => ({
      rootId: t.rootId,
      channelId: t.channelId,
      status: t.status,
      title: t.title ?? t.rootSnippet,
      lastLabel: t.lastLabel,
      lastSnippet: t.lastSnippet,
      lastAt: t.lastAt,
      reportKind: t.reportKind ?? null,
      waiting: t.waiting ? { since: t.waiting.since } : null,
    })),
  })
}

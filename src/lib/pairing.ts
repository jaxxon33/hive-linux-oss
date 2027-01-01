// Getting this device approved: what it is called, and the wait for the owner's yes.
import { ApiError, type PairingPoll } from './api'
import { phone } from './phone'
import { android, web } from './platform'

/** The name the owner sees under Paired devices and in the approval question. */
export function deviceLabel(): string {
  if (android) return `Hive on ${phone()?.deviceName() || 'Android'}`
  if (!web) return 'Hive 2 desktop (Linux)'
  const agent = navigator.userAgent
  const browser = [['Edg/', 'Edge'], ['Firefox/', 'Firefox'], ['Chrome/', 'Chrome'], ['Safari/', 'Safari']].find(([mark]) => agent.includes(mark))
  return `Hive in ${browser?.[1] ?? 'a browser'}`
}

export const PAIRING_POLL_MS = 3000
/** The server answers "expired" itself after 10 minutes. This only ends the wait for a code it has forgotten. */
export const PAIRING_LIMIT_MS = 11 * 60_000
/** Worth asking again: the phone lost its connection for a moment, or the server is restarting. */
const PASSING = new Set(['network', 'http', 'setup_http'])

/** Ask until the owner answers. A failed poll keeps waiting, like the iPhone app: the code is still good. */
export async function waitForApproval(
  poll: () => Promise<Pick<PairingPoll, 'status'>>,
  stopped: () => boolean,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => number = Date.now,
): Promise<'approved' | 'expired' | 'stopped'> {
  const deadline = now() + PAIRING_LIMIT_MS
  for (;;) {
    await sleep(PAIRING_POLL_MS)
    if (stopped()) return 'stopped'
    try {
      const { status } = await poll()
      if (stopped()) return 'stopped'
      if (status === 'approved' || status === 'expired') return status
    } catch (e) {
      if (stopped()) return 'stopped'
      if (!(e instanceof ApiError) || !PASSING.has(e.kind)) throw e
    }
    if (now() > deadline) return 'expired'
  }
}

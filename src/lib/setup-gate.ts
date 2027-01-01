// First-owner setup gate for unclaimed self-hosted servers (matches hive-apple's
// `needsOwnerSetup` / `hive2.setup.pending.<server>`).

export const SETUP_PENDING_PREFIX = 'hive.setup.pending.'

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** Read the persisted unclaimed-server flag for `server`. Storage errors fail open. */
export function readSetupPending(storage: StorageLike | null | undefined, server: string | null | undefined): boolean {
  if (!storage || !server) return false
  try {
    return storage.getItem(SETUP_PENDING_PREFIX + server) === '1'
  } catch {
    return false
  }
}

/** Persist or clear the unclaimed-server flag for `server`. */
export function writeSetupPending(
  storage: StorageLike | null | undefined,
  server: string | null | undefined,
  pending: boolean,
): void {
  if (!storage || !server) return
  try {
    if (pending) storage.setItem(SETUP_PENDING_PREFIX + server, '1')
    else storage.removeItem(SETUP_PENDING_PREFIX + server)
  } catch {
    // Private mode or full storage: keep the gate in memory for this session.
  }
}

/** Derive whether first-owner setup is pending from `/api/setup/status`.
 *  Returns null when `claimed` is absent or not a boolean (legacy servers). */
export function setupPendingFromStatus(status: { claimed?: unknown } | null | undefined): boolean | null {
  return typeof status?.claimed === 'boolean' ? !status.claimed : null
}

/** True while navigation must stay locked to Settings. */
export function isSetupGated(hasServer: boolean, needsOwnerSetup: boolean): boolean {
  return !hasServer || needsOwnerSetup
}

/** True when the user and deep links may leave Settings for the main views. */
export function canLeaveSettings(hasServer: boolean, needsOwnerSetup: boolean): boolean {
  return hasServer && !needsOwnerSetup
}

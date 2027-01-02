// Requests from the browser build to its own server. The page is served by
// hive-api, so the owner's session cookie (HttpOnly) goes along by itself; a
// browser that is paired instead sends its device token.

export interface Failure {
  kind: string
  message: string
}

/** The `{kind, message}` shape the native commands reject with. */
export const failure = (kind: string, message: string): Failure => ({ kind, message })
export const invalid = (message: string) => failure('invalid', message)
export const unexpected = () =>
  failure('unexpected_response', 'The relay did not confirm this message. Your draft is saved.')

const TOKEN = 'hive.web.device'
export const deviceToken = {
  get: () => {
    try {
      return localStorage.getItem(TOKEN)
    } catch {
      return null
    }
  },
  set: (token: string) => {
    try {
      localStorage.setItem(TOKEN, token)
    } catch {
      throw failure('storage', 'This browser could not save the pairing. Allow site storage or free up space, then get a new code.')
    }
  },
  clear: () => {
    try {
      localStorage.removeItem(TOKEN)
      return true
    } catch {
      return false
    }
  },
}

/** Is the owner signed in here? null until the server has been asked. */
let signedIn: boolean | null = null
let sessionGeneration = 0
let sessionFlight: Promise<boolean> | null = null

export async function session(fresh = false): Promise<boolean> {
  if (!fresh && signedIn !== null) return signedIn
  if (!fresh && sessionFlight) return sessionFlight
  const generation = ++sessionGeneration
  const probe = send('/api/auth/session', { headers: {} })
    .then(json<{ signedIn?: boolean }>)
    .then(reply => {
      const active = reply.signedIn === true
      if (generation === sessionGeneration) signedIn = active
      return active
    })
    .finally(() => {
      if (sessionFlight === probe) sessionFlight = null
    })
  sessionFlight = probe
  return probe
}
export const setSession = (value: boolean | null) => {
  sessionGeneration += 1
  sessionFlight = null
  signedIn = value
}

export async function send(path: string, init: RequestInit, timeout = 30_000): Promise<Response> {
  try {
    return await fetch(path, {
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
      ...init,
    })
  } catch (error) {
    const late = error instanceof DOMException && error.name === 'TimeoutError'
    throw failure('network', late ? 'The server took too long to answer.' : "Network error: couldn't reach the server.")
  }
}

/** A request with whatever credential this browser has. Writes carry the
 *  header hive-api requires, which other sites cannot send. */
export async function request(method: string, path: string, body?: unknown, timeout?: number): Promise<Response> {
  const headers: Record<string, string> = {}
  if (!(await session())) {
    const token = deviceToken.get()
    if (token) headers.Authorization = `Device ${token}`
  }
  if (method !== 'GET') headers['x-buzz-triage'] = '1'
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const reply = await send(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, timeout)
  // The session may have ended: ask again before the next request.
  if (reply.status === 401) setSession(null)
  return reply
}

/** The reply's JSON, or the server's own error message. */
export async function json<T>(reply: Response): Promise<T> {
  if (!reply.ok) throw await refusal(reply)
  if (reply.status === 204) return {} as T
  try {
    return (await reply.json()) as T
  } catch {
    throw failure('bad_response', 'The server sent an unreadable response.')
  }
}

export async function refusal(reply: Response): Promise<Failure> {
  const said = (await reply.json().catch(() => null)) as { error?: unknown } | null
  const kind = reply.status === 401 || reply.status === 403 ? 'auth_rejected' : 'http'
  return failure(kind, typeof said?.error === 'string' ? said.error : `HTTP ${reply.status}`)
}

export const get = <T>(path: string, timeout?: number) => request('GET', path, undefined, timeout).then(json<T>)
export const post = <T>(path: string, body: unknown, timeout?: number) => request('POST', path, body, timeout).then(json<T>)

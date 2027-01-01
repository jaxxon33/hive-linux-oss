// One WebDriver and one active session at a time per standalone e2e script.
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

export function webDriver(url) {
  const groups = new Set()
  let session, closing, stopping

  function start(command, args, options = {}) {
    if (stopping) throw Error('WebDriver is shutting down')
    // On Linux, detached makes the child the leader of its own process group.
    // Keep the group even if its leader exits before its browser children.
    const child = spawn(command, args, { stdio: 'ignore', ...options, detached: true })
    if (child.pid) groups.add(child.pid)
    return child
  }

  async function wd(method, path, body, signal) {
    const response = await fetch(url + path, {
      method, signal, headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const { value } = await response.json()
    if (value?.error) throw Error(`${value.error}: ${value.message}`)
    if (method === 'POST' && path === '/session') {
      session = value.sessionId ?? value.capabilities?.sessionId
    }
    return value
  }

  // Displays opens two sessions in sequence. A signal during either DELETE
  // must wait for the same request before stopping the driver.
  function closeSession() {
    if (!session) return
    closing ??= wd('DELETE', `/session/${session}`, undefined, AbortSignal.timeout(3000))
      .finally(() => { session = undefined; closing = undefined })
    return closing
  }

  function signalGroups(signal) {
    for (const pid of groups) {
      try {
        process.kill(-pid, signal)
      } catch (error) {
        if (error.code !== 'ESRCH') console.warn('Could not stop process group', pid, error)
        else groups.delete(pid)
      }
    }
  }

  async function shutdown() {
    try {
      await closeSession()
    } catch (error) {
      console.warn('Could not close WebDriver session:', error.message)
      process.exitCode = 1
    } finally {
      signalGroups('SIGTERM')
      for (let n = 0; groups.size && n < 20; n++) {
        await delay(25)
        signalGroups(0)
      }
      signalGroups('SIGKILL')
    }
  }

  function cleanup() {
    return stopping ??= shutdown()
  }

  process.on('SIGINT', () => cleanup().then(() => process.exit(130)))
  process.on('SIGTERM', () => cleanup().then(() => process.exit(143)))
  // The exit event cannot await HTTP or timers (e.g. an uncaught spawn error).
  process.on('exit', () => signalGroups('SIGKILL'))
  return { start, wd, closeSession, cleanup }
}

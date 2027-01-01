import { afterEach, expect, it, vi } from 'vitest'
import { ApiError } from './api'
import { deviceLabel, waitForApproval } from './pairing'

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

/** Answers each poll in turn on a clock that only moves while waiting. */
function run(answers: (string | Error)[], stopped: () => boolean = () => false) {
  let time = 0, polls = 0
  const poll = async () => {
    const answer = answers[Math.min(polls++, answers.length - 1)]
    if (answer instanceof Error) throw answer
    return { status: answer } as { status: 'pending' }
  }
  const result = waitForApproval(poll, stopped, async (ms) => { time += ms }, () => time)
  return { result, polls: () => polls, time: () => time }
}

it('keeps waiting through a lost connection and a restarting server', async () => {
  const wait = run([new ApiError('network', 'down'), 'pending', new ApiError('http', 'HTTP 502'), new ApiError('setup_http', 'HTTP 503'), 'approved'])
  expect(await wait.result).toBe('approved')
  expect(wait.polls()).toBe(5)
})

it('reports the code as expired, also when the server has forgotten it', async () => {
  expect(await run(['pending', 'expired']).result).toBe('expired')
  const forgotten = run([new ApiError('http', 'HTTP 404')])
  expect(await forgotten.result).toBe('expired')
  expect(forgotten.time()).toBeGreaterThan(10 * 60_000)
  expect(forgotten.time()).toBeLessThan(12 * 60_000)
})

it('shows a failure that waiting cannot fix', async () => {
  await expect(run([new ApiError('storage', 'Android Keystore write failed')]).result).rejects.toThrow('Keystore')
  await expect(run([new Error('The server changed.')]).result).rejects.toThrow('server changed')
})

it('stops without asking again once Settings is left', async () => {
  let left = false
  const wait = run(['pending'], () => left)
  left = true
  expect(await wait.result).toBe('stopped')
  expect(wait.polls()).toBe(0)
})

it('names an Android phone after itself, not as a Linux desktop', async () => {
  expect(deviceLabel()).toBe('Hive 2 desktop (Linux)')
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 16; wv)' })
  vi.stubGlobal('__hivePhone', { deviceName: () => 'moto g57' })
  vi.resetModules()
  expect((await import('./pairing')).deviceLabel()).toBe('Hive on moto g57')
})

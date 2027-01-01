// Run standalone on Linux with a matching Chrome and ChromeDriver.
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { webDriver } from './webdriver.mjs'

async function fixture(mode, log) {
  // Never create a session on another run's driver if the port is busy.
  const base = `/cleanup-${process.pid}`
  const url = 'http://127.0.0.1:19595' + base
  const { start, wd, cleanup } = webDriver(url)
  try {
    const driver = start(process.env.CHROMEDRIVER_BINARY ?? 'chromedriver',
      ['--port=19595', `--url-base=${base}`, '--verbose', `--log-path=${log}`])
    process.send({ group: driver.pid })
    for (let i = 0; i < 100; i++) {
      if (driver.exitCode !== null) throw Error('ChromeDriver failed to start')
      if (await fetch(url + '/status').then(r => r.ok, () => false)) break
      await delay(50)
    }
    const { capabilities } = await wd('POST', '/session', { capabilities: { alwaysMatch: {
      browserName: 'chrome',
      'goog:chromeOptions': {
        binary: process.env.CHROMIUM_BINARY ?? '/usr/bin/chromium',
        args: ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage'],
      },
    } } })
    process.send({ browser: capabilities['goog:processID'] })
    if (mode === 'failure') throw Error('deliberate fixture failure')
    if (mode === 'frozen') driver.kill('SIGSTOP')
    if (mode === 'SIGINT' || mode === 'SIGTERM') {
      process.kill(process.pid, mode)
      await delay(10000)
    }
  } finally {
    await cleanup()
  }
}

function alive(pid) {
  try { process.kill(pid, 0); return true }
  catch (error) { if (error.code !== 'ESRCH') throw error; return false }
}

async function check(mode, expected) {
  const dir = mkdtempSync(join(tmpdir(), 'hive-cleanup-'))
  const log = join(dir, 'driver.log')
  const child = fork(new URL(import.meta.url), [mode, log], {
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'], timeout: 25000, killSignal: 'SIGKILL',
  })
  let errors = ''
  child.stderr.on('data', chunk => { errors += chunk })
  const ids = {}
  child.on('message', message => Object.assign(ids, message))
  try {
    const [code, signal] = await once(child, 'close')
    assert.ok(ids.group && ids.browser, errors || 'expected a real browser session')
    assert.equal(code, expected, `${mode} exited with ${code ?? signal}`)
    if (mode === 'failure') assert.match(errors, /deliberate fixture failure/)
    if (mode === 'frozen') assert.match(errors, /Could not close WebDriver session/)
    if (mode !== 'frozen') assert.match(readFileSync(log, 'utf8'), /RESPONSE Quit/)
    for (let i = 0; i < 40 && alive(-ids.group); i++) await delay(50)
    assert.ok(!alive(ids.browser), 'Chrome survived')
    assert.ok(!alive(-ids.group), 'driver group survived')
    console.log(`PASS ${mode} (exit ${code}): Chrome and its process group are gone`)
  } finally {
    if (ids.group && alive(-ids.group)) process.kill(-ids.group, 'SIGKILL')
    rmSync(dir, { recursive: true, force: true })
  }
}

if (process.send) {
  await fixture(process.argv[2], process.argv[3])
} else {
  await check('success', 0)
  await check('failure', 1)
  await check('SIGINT', 130)
  await check('SIGTERM', 143)
  await check('frozen', 1)
}

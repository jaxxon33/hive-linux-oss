import activity from '../../src-tauri/gen/android/app/src/main/java/au/net/x/hive2android/MainActivity.kt?raw'
import voice from '../../src-tauri/gen/android/app/src/main/java/au/net/x/hive2android/HiveVoice.kt?raw'
import { describe, expect, it } from 'vitest'

// Native callbacks are outside the browser test runtime. Inspect each owner
// separately so a guard on the initial call cannot mask an unsafe callback.
function method(source: string, name: string) {
  const start = source.indexOf('fun ' + name + '(')
  expect(start, name).toBeGreaterThanOrEqual(0)
  const indent = source.slice(source.lastIndexOf('\n', start) + 1, start).match(/^ */)?.[0] ?? ''
  const end = source.indexOf('\n' + indent + '}', start)
  expect(end, name).toBeGreaterThan(start)
  return source.slice(start, end)
}

describe('Android callback lifetime', () => {
  it('cancels pending opens before destroying the activity', () => {
    const destroy = method(activity, 'onDestroy')
    expect(destroy).toMatch(/removeCallbacks\(it\)[\s\S]*openRetry = null[\s\S]*super\.onDestroy/)
    expect(destroy).toContain('webView = null')
    const retry = method(activity, 'scheduleOpenRetry')
    expect(retry).toMatch(/removeCallbacks\(it\)[\s\S]*isFinishing \|\| isDestroyed[\s\S]*postDelayed/)
    expect(method(activity, 'deliverOpen')).toMatch(/evaluateJavascript[\s\S]*if \(isFinishing \|\| isDestroyed\) return@evaluateJavascript/)
  })

  it('checks the activity again after asynchronous back navigation', () => {
    expect(method(activity, 'handleOnBackPressed')).toMatch(/evaluateJavascript[\s\S]*handled != "true" && !isFinishing && !isDestroyed/)
  })

  it('cancels delayed call checks on close and clears the voice queue on destroy', () => {
    expect(method(voice, 'close')).toContain('main.removeCallbacks(callCheck)')
    expect(method(voice, 'destroy')).toContain('main.removeCallbacksAndMessages(null)')
  })
})

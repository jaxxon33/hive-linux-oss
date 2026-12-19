import { expect, test } from 'vitest'
import { ThreadTrace } from './thread-trace'

test('a bounded history survives reopening and clear, without raw identifiers', () => {
  let saved: string | null = null
  const storage = () => ({
    getItem: () => saved,
    setItem: (_: string, value: string) => { saved = value },
    removeItem: () => { saved = null },
  })
  const trace = new ThreadTrace(storage)
  trace.record('search', 'first')
  for (let n = 0; n < 98; n++) trace.record('resume')
  trace.record('ignored', 'destination', null, 42)
  trace.record('visible', 'destination')
  const restored = new ThreadTrace(storage)
  const rows = restored.read()
  expect(rows).toHaveLength(100)
  expect(rows[0].step).toBe('resume')
  expect(rows[98].thread).toBe(rows[99].thread)
  expect(restored.report()).toContain('moved 42ms ago')
  expect(saved).not.toContain('destination')
  restored.clear()
  expect(trace.read()).toEqual([])
})

test('send and submit use full IDs even when the trace cannot be saved', () => {
  const trace = new ThreadTrace(() => { throw Error('unavailable') })
  expect(trace.allows('thread-one', 'thread-one', 'send')).toBe(true)
  expect(trace.allows('thread-one', 'thread-two', 'submit')).toBe(false)
  expect(trace.allows('thread-one', null, 'send')).toBe(false)
})

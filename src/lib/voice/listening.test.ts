// Ported from the iPhone app's VoiceSpeechPolicyTests.swift.
import { expect, it } from 'vitest'
import { Endpointer, listenPolicy, MANUAL } from './listening'

const listen = (mode: Parameters<typeof listenPolicy>[0], ...words: [number, string][]) => {
  const e = new Endpointer(listenPolicy(mode), 0)
  for (const [at, text] of words) e.update(text, at)
  return e
}

it('gives up when nothing is heard', () => {
  for (const e of [listen('command'), listen('command', [1000, '  \n'])]) {
    expect([e.check(7900), e.check(8000)]).toEqual(['waiting', 'silence'])
  }
})

it('ends when the words stop changing', () => {
  const e = listen('confirm', [1000, 'se'], [1500, 'send'], [1800, 'send'])
  expect([e.check(2400), e.check(2500), e.text]).toEqual(['waiting', 'finished', 'send'])
})

it('waits longer for a dictated message', () => {
  const e = listen('dictation', [3000, 'tell it to ship'])
  expect([e.check(4500), e.check(5000)]).toEqual(['waiting', 'finished'])
})

it('takes what was heard after the longest wait', () => {
  const e = listen('command', ...Array.from({ length: 15 }, (_, n) => [(n + 1) * 1000, 'a'.repeat(n + 1)] as [number, string]))
  expect([e.check(15_000), e.text]).toEqual(['finished', 'a'.repeat(15)])
})

it('listens until Done in the composer', () => {
  const e = new Endpointer(MANUAL, 0)
  expect(e.check(600_000)).toBe('waiting')
  e.update('thinking mid sentence', 601_000)
  expect(e.check(6_000_000)).toBe('waiting')
})

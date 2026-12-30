// The phone's microphone and voice, from HiveVoice.kt. `voice()` is null
// everywhere but the Android app, so Linux and the browser show no voice buttons.
//
// Only one thing may talk or listen at a time. It holds a VoiceTurn; starting
// another ends it.
import { feedback } from '../feedback.svelte'
import { Endpointer, type ListenPolicy } from './listening'

interface VoiceBridge {
  /** Asks for the microphone if needed. Answers `prepared`. */
  prepare(id: string): void
  /** Takes over the phone's audio. False when something else, such as a call, has it. */
  begin(): boolean
  end(): void
  /** Answers `spoken`. */
  speak(id: string, text: string): void
  stopSpeaking(): void
  /** Sends `listening` once the microphone is on, then `words` as they are recognised,
   *  until finishListening (answers `heard`) or cancelListening. */
  listen(id: string, hints: string): void
  finishListening(): void
  cancelListening(): void
  openSettings(): void
}

type VoiceMessage =
  | { type: 'prepared'; id: string; state: VoiceState }
  | { type: 'spoken'; id: string; ok: boolean }
  | { type: 'listening'; id: string }
  /** Everything heard so far. */
  | { type: 'words'; id: string; text: string }
  | { type: 'heard'; id: string; text: string }
  | { type: 'failed'; id: string; reason: string }
  /** A call, another app, or leaving Hive took the audio. */
  | { type: 'interrupted' }

export type VoiceState = 'ready' | 'denied' | 'unsupported' | 'language' | 'downloading'

export const voice = (): VoiceBridge | null =>
  (globalThis as unknown as { __hiveVoice?: VoiceBridge }).__hiveVoice ?? null

/** Why this phone can't listen, or null when it can. */
export function listenProblem(state: VoiceState): string | null {
  switch (state) {
    case 'ready': return null
    case 'denied': return "Hive isn't allowed to use the microphone."
    case 'unsupported': return "This phone can't recognise speech on its own yet."
    case 'language': return "This phone can't recognise speech in your language on its own yet."
    case 'downloading': return 'This phone is downloading its speech files. Try again in a few minutes.'
  }
}

export interface ListenOptions {
  /** Names to listen for, so "Sol" isn't heard as "soul". */
  hints?: readonly string[]
  /** The microphone is on. */
  onReady?: () => void
  /** Everything heard so far. */
  onWords?: (soFar: string) => void
}

/** Longest wait for the microphone; the first time, the phone may still be loading its speech files. */
const READY = 15_000

export type Heard = { result: 'words'; text: string } | { result: 'silence' } | { result: 'failed'; message: string; text: string } | { result: 'ended' }

/** Waiting for one answer from Kotlin, by id. */
const waiting = new Map<string, (message: VoiceMessage) => void>()
let current: VoiceTurn | null = null

function receive(message: VoiceMessage) {
  if (message.type === 'interrupted') current?.interrupt()
  else waiting.get(message.id)?.(message)
}
if (typeof window !== 'undefined') (window as unknown as { __hiveVoiceEvent?: typeof receive }).__hiveVoiceEvent = receive

/** Can this phone listen? Asks for the microphone the first time. */
export function prepareVoice(): Promise<VoiceState> {
  const bridge = voice()
  if (!bridge) return Promise.resolve('unsupported')
  const id = crypto.randomUUID()
  return new Promise((resolve) => {
    waiting.set(id, (message) => {
      if (message.type !== 'prepared') return
      waiting.delete(id)
      resolve(message.state)
    })
    bridge.prepare(id)
  })
}

/** Something is talking or listening now. */
export const voiceBusy = () => current !== null

/** Take the phone's audio, or null when it can't be had. */
export function startVoice(onInterrupted: () => void): VoiceTurn | null {
  current?.interrupt()
  if (!voice()?.begin()) return null
  feedback.setVoiceActive(true)
  return (current = new VoiceTurn(onInterrupted))
}

export class VoiceTurn {
  /** Settles whatever is being waited for; replaced by each speak and listen. */
  private stop: (() => void) | null = null
  private finishing = false

  constructor(private onInterrupted: () => void) {}

  get active() {
    return current === this
  }

  interrupt() {
    if (!this.active) return
    this.end()
    this.onInterrupted()
  }

  end() {
    if (!this.active) return
    this.stop?.()
    current = null
    voice()?.end()
    feedback.setVoiceActive(false)
  }

  /** Resolves when it has been said or cut off; false when this phone can't read aloud. */
  speak(text: string): Promise<boolean> {
    return this.once<boolean>(true, () => voice()?.stopSpeaking(), (id) => voice()?.speak(id, text), (message, done) => {
      if (message.type === 'spoken') done(message.ok)
    })
  }

  async listen(policy: ListenPolicy, { hints = [], onReady, onWords }: ListenOptions = {}): Promise<Heard> {
    const asked = Date.now()
    let endpointer: Endpointer | null = null
    let timer: ReturnType<typeof setInterval> | undefined
    this.finishing = false
    const ready = () => {
      if (endpointer) return
      endpointer = new Endpointer(policy, Date.now())
      feedback.play('voiceStart')
      onReady?.()
    }
    const heard = await this.once<Heard>({ result: 'ended' }, () => voice()?.cancelListening(), (id, done) => {
      timer = setInterval(() => {
        if (this.finishing) return
        if (endpointer) {
          // Words seen so far are guesses; finishing brings the recognizer's last word.
          if (endpointer.check(Date.now()) !== 'waiting') this.finishListening()
        } else if (Date.now() - asked > READY) {
          voice()?.cancelListening()
          done({ result: 'failed', message: "Couldn't start the microphone.", text: '' })
        }
      }, 100)
      voice()?.listen(id, JSON.stringify(hints))
    }, (message, done) => {
      if (message.type === 'listening') ready()
      else if (message.type === 'words') {
        ready()
        endpointer!.update(message.text, Date.now())
        onWords?.(endpointer!.text)
      } else if (message.type === 'heard') {
        const text = message.text.trim() || (endpointer?.text ?? '')
        done(text ? { result: 'words', text } : { result: 'silence' })
      } else if (message.type === 'failed') done({ result: 'failed', message: message.reason, text: endpointer?.text ?? '' })
    })
    clearInterval(timer)
    if (endpointer) feedback.play('voiceStop')
    return heard
  }

  /** Take the last words, then stop listening. */
  finishListening() {
    this.finishing = true
    voice()?.finishListening()
  }

  private once<T>(stopped: T, cancel: () => void, start: (id: string, done: (value: T) => void) => void,
    on: (message: VoiceMessage, done: (value: T) => void) => void): Promise<T> {
    this.stop?.()
    if (!this.active) return Promise.resolve(stopped)
    const id = crypto.randomUUID()
    return new Promise((resolve) => {
      const done = (value: T) => {
        if (!waiting.delete(id)) return
        this.stop = null
        resolve(value)
      }
      this.stop = () => {
        cancel()
        done(stopped)
      }
      waiting.set(id, (message) => on(message, done))
      start(id, done)
    })
  }
}

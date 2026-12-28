// The Talk conversation: report, move through the list, settle, snooze, and
// reply with a read-back. Same rules as the iPhone app's VoiceConversation.swift.
//
// It has no audio, network or UI. `handle` takes what happened and returns what
// to do next; talk.svelte.ts does it.
// - A reply is read back word for word, with who it goes to.
// - Only a clear "send" or "yes" sends. Anything else, or silence, cancels.
// - A reply is sent at most once. After an unclear result the list is read
//   again and the owner chooses again; nothing is replayed.
// - An interruption ends the conversation and never sends.
import { NOTHING, overview, sentence, summary, type VoiceItem } from './report'

export type SnoozePreset = '1h' | 'tomorrow' | 'monday'
export type ListenMode = 'command' | 'snoozeChoice' | 'dictation' | 'confirm'
/** `turn` comes back with what was heard, so late words never answer a later prompt. */
export interface Listen { mode: ListenMode; turn: number }
/** `name` is how it is said; `title` is the exact name to mention. */
export interface Recipient { pubkey: string; name: string; title: string }
export interface VoiceSend { draftId: string; item: VoiceItem; recipient: Recipient; text: string }
export interface VoiceAction { requestId: string; item: VoiceItem; preset: SnoozePreset | null }
export type EndReason = 'finished' | 'empty' | 'cancelled' | 'timedOut' | 'interrupted' | 'opened' | 'unrecognised'

export type VoiceEffect =
  | { do: 'speak'; text: string; listen?: Listen }
  /** Find who the reply goes to: whoever wrote the latest message. */
  | { do: 'recipient'; item: VoiceItem }
  | { do: 'send'; request: VoiceSend }
  /** Settle, or snooze when there is a preset. */
  | { do: 'act'; request: VoiceAction }
  | { do: 'refresh' }
  | { do: 'open'; rootId: string }
  | { do: 'end'; reason: EndReason }

/** confirmed: the server shows it. stale: the thread had changed, nothing was
 *  done. uncertain: it may have happened. failed: it did not. */
export type ActionOutcome = 'confirmed' | 'stale' | 'uncertain' | 'failed'
export type SendOutcome = { result: 'sent' | 'uncertain' } | { result: 'failed'; reason: string }

export type VoiceEvent =
  | { type: 'start'; items: VoiceItem[] }
  | { type: 'heard'; text: string; turn: number }
  | { type: 'silence'; turn: number }
  | { type: 'interrupted' }
  | { type: 'stop' }
  | { type: 'recipient'; found: Recipient | null; rootId: string }
  | { type: 'sent'; draftId: string; outcome: SendOutcome }
  | { type: 'acted'; requestId: string; outcome: ActionOutcome; message: string }
  /** The list read again, or null when it could not be. */
  | { type: 'refreshed'; items: VoiceItem[] | null }

export type VoiceCommand =
  | { command: 'next' | 'previous' | 'repeat' | 'open' | 'reply' | 'settle' | 'stop' }
  /** null asks which. */
  | { command: 'snooze'; preset: SnoozePreset | null }

// ---- what was said ----

/** Lower-case words. Apostrophes vanish ("that's" is "thats"); other punctuation separates. */
const words = (text: string) => text.toLowerCase().replace(/['’]/g, '').match(/[\p{L}\p{N}]+/gu) ?? []

const COMMANDS: Record<string, VoiceCommand['command']> = {
  next: 'next', skip: 'next',
  previous: 'previous', back: 'previous',
  repeat: 'repeat', again: 'repeat',
  open: 'open',
  reply: 'reply', respond: 'reply', answer: 'reply',
  settle: 'settle', settled: 'settle',
  snooze: 'snooze',
  stop: 'stop', cancel: 'stop', quit: 'stop', exit: 'stop', goodbye: 'stop',
}
const SEND = new Set(['send', 'send it', 'send reply', 'send message', 'send it now', 'yes', 'yes send', 'yes send it',
  'yes please', 'yes please send it', 'yeah send it'])
const CANCEL = new Set(['cancel', 'never mind', 'nevermind', 'stop', 'no'])

/** The different values these words stand for. */
function meanings<T>(heard: string[], table: Record<string, T>): T[] {
  return [...new Set(heard.filter((w) => Object.hasOwn(table, w)).map((w) => table[w]))]
}

/** One command in a short phrase. Two commands, or a long ramble, is null. */
export function voiceCommand(text: string): VoiceCommand | null {
  const heard = words(text)
  if (!heard.length || heard.length > 6) return null
  const phrase = heard.join(' ')
  if (phrase === 'thats all' || phrase === 'that is all') return { command: 'stop' }
  // Android's recognizer often hears a lone "settle" as "set".
  if (phrase === 'set' || phrase === 'set it') return { command: 'settle' }
  const found = meanings(heard, COMMANDS)
  if (found.length !== 1) return null
  const [command] = found
  // These two commands change a thread immediately. Match the whole request
  // so a stray keyword in "don't settle" or "not tomorrow" cannot act.
  if (command !== 'settle' && command !== 'snooze') return { command }
  const request = withoutPlease(heard)
  if (command === 'settle') {
    return /^(settle|settled)( it| this| that| this one| that one| this thread| that thread)?$/.test(request)
      ? { command } : null
  }
  if (!/^snooze( |$)/.test(request)) return null
  const choice = snoozeChoiceWords(request)
  if (!choice) return { command, preset: null }
  const preset = presetFor(choice)
  return preset ? { command, preset } : null
}

function withoutPlease(heard: string[]): string {
  return heard.join(' ').replace(/^please /, '').replace(/ please$/, '')
}

/** The answer to "1 hour, tomorrow, or Monday?", or null. */
export function snoozeChoice(text: string): SnoozePreset | null {
  const heard = words(text)
  return heard.length <= 5 ? presetFor(snoozeChoiceWords(withoutPlease(heard))) : null
}

function snoozeChoiceWords(request: string): string {
  return request.replace(/^snooze( it| this| that)?( |$)/, '')
}

function presetFor(choice: string): SnoozePreset | null {
  if (/^(for )?(1h|hour|(an|one|1) hour)$/.test(choice)) return '1h'
  if (/^(until |till |for )?tomorrow$/.test(choice)) return 'tomorrow'
  if (/^(until |till |for )?monday$/.test(choice)) return 'monday'
  return null
}

/** The whole phrase must say send: "yes but change it" does not. */
export const saysSend = (text: string) => SEND.has(words(text).join(' '))
export const saysCancel = (text: string) => CANCEL.has(words(text).join(' '))

// ---- the conversation ----

export type Phase = 'idle' | 'command' | 'snoozeChoice' | 'recipient' | 'dictating' | 'confirming' | 'sending' | 'acting' | 'refreshing' | 'finished'

const COMMAND_PROMPT = 'Say next, reply, settle, snooze, or stop.'

export class VoiceConversation {
  phase: Phase = 'idle'
  items: VoiceItem[] = []
  /** The reply that has been read back, until it is sent or dropped. */
  draft: VoiceSend | null = null
  private index = 0
  private recipient: Recipient | null = null
  /** The settle, snooze or send whose result is awaited. */
  private awaiting: string | null = null
  private turn = 0
  private listeningTurn: number | null = null
  private misses = 0

  constructor(private makeId: () => string = () => crypto.randomUUID()) {}

  get current(): VoiceItem | undefined {
    return this.items[this.index]
  }

  get finished() {
    return this.phase === 'finished'
  }

  handle(event: VoiceEvent): VoiceEffect[] {
    if (this.finished) return []
    switch (event.type) {
      case 'start':
        if (this.phase !== 'idle') return []
        this.items = event.items
        return this.present(overview(event.items))
      case 'heard':
        return this.take(event.turn) ? this.heard(event.text) : []
      case 'silence':
        return this.take(event.turn) ? this.finish('timedOut', "I didn't hear anything. Cancelled. Nothing was sent.") : []
      case 'interrupted':
        return this.finish('interrupted')
      case 'stop':
        return this.finish('cancelled')
      case 'recipient':
        return this.resolved(event.found, event.rootId)
      case 'sent':
        return this.sent(event.draftId, event.outcome)
      case 'acted':
        return this.acted(event.requestId, event.outcome, event.message)
      case 'refreshed':
        return this.refreshed(event.items)
    }
  }

  private take(turn: number) {
    if (this.listeningTurn !== turn) return false
    this.listeningTurn = null
    return true
  }

  private ask(phase: Phase, text: string, mode: ListenMode = 'command'): VoiceEffect[] {
    this.phase = phase
    this.listeningTurn = ++this.turn
    return [{ do: 'speak', text, listen: { mode, turn: this.turn } }]
  }

  private finish(reason: EndReason, say?: string): VoiceEffect[] {
    // A reply already handed over can't be recalled; one still being confirmed is dropped.
    if (this.phase !== 'sending') this.draft = null
    this.listeningTurn = null
    this.phase = 'finished'
    return [...(say ? [{ do: 'speak' as const, text: say }] : []), { do: 'end', reason }]
  }

  private present(prefix = ''): VoiceEffect[] {
    const item = this.current
    if (!item) return this.finish('empty', NOTHING)
    return this.ask('command', [prefix, summary(item, this.index + 1, this.items.length), COMMAND_PROMPT].filter(Boolean).join(' '))
  }

  private heard(text: string): VoiceEffect[] {
    switch (this.phase) {
      case 'command':
        return this.command(text)
      case 'snoozeChoice': {
        const preset = snoozeChoice(text)
        return preset ? this.act(preset) : this.ask('command', 'Okay, not snoozing. What next?')
      }
      case 'dictating':
        return this.dictated(text.trim())
      case 'confirming':
        return this.confirmed(text)
      default:
        return []
    }
  }

  private command(text: string): VoiceEffect[] {
    const said = voiceCommand(text)
    const item = this.current
    if (!said || !item) {
      // Asked again once; a second miss in a row ends the conversation.
      if (++this.misses >= 2) return this.finish('unrecognised', "I didn't catch that. Stopping.")
      return this.ask('command', `Sorry, I didn't catch that. ${COMMAND_PROMPT}`)
    }
    this.misses = 0
    switch (said.command) {
      case 'next':
        if (this.index + 1 >= this.items.length) return this.ask('command', `That was the last one. ${COMMAND_PROMPT}`)
        this.index++
        return this.present()
      case 'previous':
        if (this.index === 0) return this.ask('command', `That is the first one. ${COMMAND_PROMPT}`)
        this.index--
        return this.present()
      case 'repeat':
        return this.present()
      case 'open':
        this.phase = 'finished'
        return [{ do: 'open', rootId: item.rootId }, { do: 'end', reason: 'opened' }]
      case 'reply':
        this.phase = 'recipient'
        return [{ do: 'recipient', item }]
      case 'settle':
        return this.act(null)
      case 'snooze':
        return said.preset ? this.act(said.preset) : this.ask('snoozeChoice', 'Snooze for 1 hour, tomorrow, or Monday?', 'snoozeChoice')
      case 'stop':
        return this.finish('cancelled', 'Okay.')
    }
  }

  // ---- settle and snooze ----

  private act(preset: SnoozePreset | null): VoiceEffect[] {
    this.awaiting = this.makeId()
    this.phase = 'acting'
    return [{ do: 'act', request: { requestId: this.awaiting, item: this.current!, preset } }]
  }

  private acted(requestId: string, outcome: ActionOutcome, message: string): VoiceEffect[] {
    if (this.phase !== 'acting' || this.awaiting !== requestId) return []
    this.awaiting = null
    const said = sentence(message)
    if (outcome === 'failed') return this.ask('command', `${said} What next?`)
    if (outcome !== 'confirmed') return this.refresh(said)
    // An item leaves the list only once the server confirms it.
    this.items = this.items.filter((_, i) => i !== this.index)
    if (!this.items.length) return this.finish('finished', `${said} That's everything.`)
    this.index = Math.min(this.index, this.items.length - 1)
    return this.present(said)
  }

  private refresh(say: string): VoiceEffect[] {
    this.phase = 'refreshing'
    return [{ do: 'speak', text: say }, { do: 'refresh' }]
  }

  private refreshed(items: VoiceItem[] | null): VoiceEffect[] {
    if (this.phase !== 'refreshing') return []
    if (!items) return this.finish('finished', "I couldn't refresh the list. Stopping.")
    const keep = this.current?.rootId
    this.items = items
    if (!items.length) return this.finish('empty', 'Nothing needs you now.')
    this.index = Math.max(0, items.findIndex((i) => i.rootId === keep))
    this.misses = 0
    return this.present('Here is where things stand.')
  }

  // ---- reply ----

  private resolved(found: Recipient | null, rootId: string): VoiceEffect[] {
    if (this.phase !== 'recipient' || this.current?.rootId !== rootId) return []
    if (!found) return this.ask('command', "I can't tell who to reply to. Open the thread to reply. What next?")
    this.recipient = found
    return this.ask('dictating', `Replying to ${found.name}. Say your message.`, 'dictation')
  }

  private dictated(text: string): VoiceEffect[] {
    if (!text || saysCancel(text)) return this.ask('command', 'Okay, no reply. What next?')
    const recipient = this.recipient!
    this.draft = { draftId: this.makeId(), item: this.current!, recipient, text }
    return this.ask('confirming', `Your reply to ${recipient.name}: ${text}. Say send to send it. Anything else cancels.`, 'confirm')
  }

  private confirmed(text: string): VoiceEffect[] {
    if (!saysSend(text)) {
      this.draft = null
      return this.ask('command', 'Cancelled. Nothing was sent. What next?')
    }
    this.awaiting = this.draft!.draftId
    this.phase = 'sending'
    return [{ do: 'send', request: this.draft! }]
  }

  private sent(draftId: string, outcome: SendOutcome): VoiceEffect[] {
    if (this.phase !== 'sending' || this.awaiting !== draftId) return []
    const name = this.draft!.recipient.name
    this.awaiting = null
    this.draft = null
    if (outcome.result === 'sent') return this.ask('command', `Sent to ${name}. What next?`)
    if (outcome.result === 'failed') return this.ask('command', `Not sent. ${sentence(outcome.reason)} What next?`)
    return this.refresh("I couldn't confirm that reply was sent. I won't send it again. Check the thread.")
  }
}

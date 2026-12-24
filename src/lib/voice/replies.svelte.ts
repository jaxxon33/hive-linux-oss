// Reads agents' messages aloud: any message on request, and the answer to a
// dictated one when it arrives (hive-apple AgentReplyPlayer.swift). It watches
// one thread at a time, only while Hive is on screen.
import { api } from '../api'
import { hive } from '../store.svelte'
import type { ThreadEvent } from '../types'
import { startVoice, voiceBusy, type VoiceTurn } from './audio'
import { joinNames, spoken, spokenName } from './report'
import { watchDecision, type AgentReply, type ReplyWatch, type WatchDecision } from './reply-watch'

export type ReplyState =
  | { is: 'idle' }
  | { is: 'waiting'; names: string }
  | { is: 'progress' | 'ready' | 'speaking'; reply: AgentReply }
  /** The opening was read; `rest` is what More reads. */
  | { is: 'spoke'; reply: AgentReply; rest: string }

const POLL = 4000

class Replies {
  state = $state<ReplyState>({ is: 'idle' })
  watch = $state.raw<ReplyWatch | null>(null)
  /** The banner shows an answer from `watch`, not a message read on request. */
  fromWatch = $state(false)
  /** This phone has nothing to read aloud with. */
  mute = $state(false)

  private handled = new Set<string>()
  private poller: ReturnType<typeof setInterval> | undefined
  private reading = false
  private turn: VoiceTurn | null = null

  /** A dictated message was sent: wait for its answer. Replaces an earlier wait. */
  begin(watch: ReplyWatch) {
    this.stop()
    this.watch = watch
    this.fromWatch = true
    this.handled = new Set()
    this.state = { is: 'waiting', names: joinNames(watch.agents.map((a) => a.name)) }
    this.poller = setInterval(() => void this.poll(), POLL)
  }

  /** Stop speaking and stop watching. */
  stop() {
    clearInterval(this.poller)
    this.turn?.end()
    this.turn = null
    this.watch = null
    this.fromWatch = false
    this.state = { is: 'idle' }
  }

  play() {
    if ('reply' in this.state) void this.speak(this.state.reply)
  }

  more() {
    if (this.state.is === 'spoke' && this.state.rest) void this.speak(this.state.reply, this.state.rest)
  }

  /** Read aloud, from the button on a message. The watch carries on. */
  read(event: ThreadEvent) {
    this.fromWatch = false
    void this.speak({ id: event.id, pubkey: event.pubkey ?? '', name: event.label, content: event.content })
  }

  /** Stop, or something else taking the audio. */
  stopSpeaking() {
    const { turn, state } = this
    this.turn = null
    turn?.end()
    if (state.is === 'speaking') this.state = { is: 'spoke', reply: state.reply, rest: '' }
  }

  private async poll() {
    const watch = this.watch
    if (!watch || this.reading || document.hidden) return
    this.reading = true
    try {
      const { events } = await api.thread(watch.rootId)
      if (this.watch !== watch) return
      const working = (pubkey: string) => hive.working({ channelId: watch.channelId, rootId: watch.rootId, pubkey })
      this.apply(watch, watchDecision(watch, events, working, this.handled, Date.now()))
    } catch {
      // Tried again on the next tick.
    } finally {
      this.reading = false
    }
  }

  private apply(watch: ReplyWatch, decision: WatchDecision) {
    // Never talk over speech, or replace an answer the owner has not heard.
    if (this.state.is === 'speaking' || this.state.is === 'ready') return
    const spoke = this.state.is === 'spoke'
    switch (decision.is) {
      case 'waiting':
        if (!spoke) this.state = { is: 'waiting', names: joinNames(watch.agents.map((a) => a.name)) }
        return
      case 'progress':
        if (!spoke) this.state = { is: 'progress', reply: decision.reply }
        return
      case 'answer':
        this.handled.add(decision.reply.id)
        this.fromWatch = true
        this.state = { is: 'ready', reply: decision.reply }
        // Talk or dictation may have the phone's audio: then it waits behind Play.
        if (decision.autoPlay && !voiceBusy()) this.play()
        return
      case 'finished':
        clearInterval(this.poller)
        if (this.state.is === 'waiting') this.stop()
    }
  }

  /** The opening, or `rest` for More. */
  private async speak(reply: AgentReply, rest?: string) {
    this.stopSpeaking()
    const words = spoken(reply.content)
    const text = rest ?? `${spokenName(reply.name)} says: ${words.opening || 'No words in that message.'}`
    const after: ReplyState = { is: 'spoke', reply, rest: rest === undefined ? words.rest : '' }
    const turn = startVoice(() => this.stopSpeaking())
    if (!turn) {
      this.state = after
      return
    }
    this.turn = turn
    this.state = { is: 'speaking', reply }
    this.mute = !(await turn.speak(text))
    if (this.turn !== turn) return
    this.turn = null
    turn.end()
    this.state = after
  }
}

export const replies = new Replies()

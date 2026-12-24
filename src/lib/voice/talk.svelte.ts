// Runs one Talk conversation: does what VoiceConversation asks (speak, listen,
// call the server) and tells it what happened. The rules are all in there.
import { api as serverApi } from '../api'
import { bindConnection } from '../connection'
import { recordRecipients } from '../recipient-order'
import { feedback } from '../feedback.svelte'
import { hive } from '../store.svelte'
import { replyRecipient, sendReply, settleOrSnooze } from './actions'
import { listenProblem, prepareVoice, startVoice, type VoiceState, type VoiceTurn } from './audio'
import { VoiceConversation, type ListenMode, type SendOutcome, type VoiceEffect, type VoiceEvent } from './conversation'
import { listenHints, listenPolicy } from './listening'
import { voiceItems } from './report'

const LISTENING: Record<ListenMode, string> = {
  command: 'Listening',
  snoozeChoice: 'Listening',
  dictation: 'Say your reply',
  confirm: 'Say send to send',
}

export class Talk {
  /** What is happening now, in a word or two. */
  status = $state('Ready')
  /** The line just spoken. */
  line = $state('')
  heard = $state('')
  active = $state(false)
  /** Why it could not start, when the microphone was the reason. */
  problem = $state<VoiceState | null>(null)

  private conversation = new VoiceConversation()
  private turn: VoiceTurn | null = null
  /** Goes up whenever something new takes over, so older work stops. */
  private job = 0
  private api
  private onOpen

  constructor(onOpen: (rootId: string) => void) {
    this.onOpen = onOpen
    const epoch = hive.connectionEpoch
    this.api = bindConnection(serverApi, () => !hive.switching && epoch === hive.connectionEpoch)
  }

  async start() {
    if (this.active) return
    const job = ++this.job
    this.conversation = new VoiceConversation()
    this.active = true
    this.status = 'Getting ready'
    this.line = this.heard = ''
    this.problem = null

    const state = await prepareVoice()
    if (job !== this.job) return
    if (state !== 'ready') {
      this.problem = state
      return this.giveUp(listenProblem(state)!)
    }
    this.status = 'Reading your list'
    // Read the server now, never the saved inbox: an old list must not be read out.
    const [device, items] = await Promise.all([this.api.deviceStatus().catch(() => null), this.read()])
    if (job !== this.job) return
    if (!device?.paired && !hive.signing.saved) return this.giveUp('Pair this device in Settings first.')
    if (!items) return this.giveUp("Couldn't reach Hive. Not reading an old list.")
    this.turn = startVoice(() => this.dispatch({ type: 'interrupted' }))
    if (!this.turn) return this.giveUp('Something else is using the sound on this phone. Try again after it.')
    this.dispatch({ type: 'start', items })
  }

  /** The Stop button, closing the screen, or leaving Hive. */
  stop() {
    if (!this.active) return
    if (this.turn) this.dispatch({ type: 'stop' })
    else this.giveUp('Stopped')
  }

  private giveUp(why: string) {
    this.finish()
    this.status = why
  }

  private finish() {
    this.job++
    this.turn?.end()
    this.turn = null
    this.active = false
    this.status = 'Done'
  }

  private read() {
    return this.api.triage().then((payload) => voiceItems(payload.threads), () => null)
  }

  private dispatch(event: VoiceEvent) {
    if (this.conversation.finished) {
      // A reply already on its way when the conversation ended: say how it went.
      if (event.type === 'sent') this.line = hive.notice = sentNotice(event.outcome)
      return
    }
    void this.run(this.conversation.handle(event))
  }

  private async run(effects: VoiceEffect[]) {
    if (!effects.length) return
    const job = ++this.job
    for (const effect of effects) {
      await this.perform(effect, () => job === this.job)
      if (job !== this.job) return
    }
  }

  /** Whatever answers an effect goes back through dispatch, which starts the next run. */
  private async perform(effect: VoiceEffect, live: () => boolean) {
    switch (effect.do) {
      case 'speak': {
        this.line = effect.text
        this.status = 'Speaking'
        const said = await this.turn?.speak(effect.text)
        if (!live()) return
        if (!said) return this.giveUp("This phone can't read aloud. Check text-to-speech in the phone's settings.")
        if (!effect.listen || !this.turn) return
        const { mode, turn } = effect.listen
        const heard = await this.turn.listen(listenPolicy(mode), {
          hints: listenHints(mode),
          onReady: () => (this.status = LISTENING[mode]),
        })
        if (!live()) return
        if (heard.result === 'words') {
          this.heard = heard.text
          return this.dispatch({ type: 'heard', text: heard.text, turn })
        }
        // A recognizer that stops working counts as silence: cancel, send nothing.
        this.dispatch({ type: 'silence', turn })
        if (heard.result === 'failed') this.line = heard.message
        return
      }
      case 'recipient': {
        this.status = 'Finding who to reply to'
        const found = await replyRecipient(this.api, effect.item)
        return this.dispatch({ type: 'recipient', found, rootId: effect.item.rootId })
      }
      case 'send': {
        this.status = 'Sending'
        const { item, recipient, draftId } = effect.request
        // Stopping Talk does not recall it; dispatch reports how it went either way.
        const outcome = await sendReply(this.api, effect.request)
        if (outcome.result === 'sent') {
          recordRecipients([recipient.pubkey])
          feedback.noteLocalSend(item.rootId, outcome.eventId)
          void hive.refresh()
        }
        return this.dispatch({ type: 'sent', draftId, outcome })
      }
      case 'act': {
        this.status = effect.request.preset ? 'Snoozing' : 'Settling'
        const { outcome, message } = await settleOrSnooze(this.api, effect.request)
        void hive.refresh()
        return this.dispatch({ type: 'acted', requestId: effect.request.requestId, outcome, message })
      }
      case 'refresh': {
        this.status = 'Refreshing'
        void hive.refresh()
        return this.dispatch({ type: 'refreshed', items: await this.read() })
      }
      case 'open':
        return this.onOpen(effect.rootId)
      case 'end':
        return this.finish()
    }
  }
}

function sentNotice(outcome: SendOutcome): string {
  switch (outcome.result) {
    case 'sent': return 'Voice reply sent'
    case 'uncertain': return 'A voice reply may not have sent. Check the thread.'
    case 'failed': return `Voice reply not sent: ${outcome.reason}`
  }
}

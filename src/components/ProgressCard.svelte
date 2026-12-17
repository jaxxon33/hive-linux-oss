<script lang="ts">
  import type { Snippet } from 'svelte'
  import { PROGRESS_LABEL, latestReply, progressTone, type ProgressCard } from '../lib/progress'
  import { approvalAction, approvalDecision, type ApprovalDecision } from '../lib/approvals'
  import { hasReceipt, parseProposal, proposalProblem, proposalSummary } from '../lib/routineProposal'
  import { toneFill, toneInk } from '../lib/tone'
  import type { ThreadEvent } from '../lib/types'

  // Owner request (2026-10-15): an agent's replies to one ask in a single card. The newest
  // reply sits on top under the state from its "Status:" line; earlier replies open on click.
  // Owner request (2026-11-17, approval cards): when that newest reply asks for approval the card
  // shows the action with Approve/Deny. A decision is read back from the thread, and an
  // older request yields its buttons to the agent's newest one.
  let {
    card,
    row,
    events = [],
    ownerPubkey,
    canApprove = false,
    latestRequestId = null,
    ondecide,
  }: {
    card: ProgressCard
    row: Snippet<[ThreadEvent]>
    /** Thread order, oldest first; used to read the decision back. */
    events?: ThreadEvent[]
    ownerPubkey?: string | null
    /** This device can sign the owner's reply. */
    canApprove?: boolean
    /** The newest request event ID from this card's agent, when it has one. */
    latestRequestId?: string | null
    ondecide?: (decision: ApprovalDecision, note?: string) => Promise<void>
  } = $props()

  let showEarlier = $state(false)
  const tone = $derived(progressTone(card.state))
  const earlier = $derived(card.replies.slice(0, -1).reverse())
  const action = $derived(approvalAction(latestReply(card).content))
  const decision = $derived(action ? approvalDecision(events, card, ownerPubkey) : null)
  // Routines from chat (2026-11-23): a proposal's Approve creates the routine.
  const proposal = $derived(action ? parseProposal(latestReply(card).content) : null)
  const problem = $derived(proposal ? proposalProblem(proposal, latestReply(card).pubkey, ownerPubkey) : null)
  // "Routine created" needs the receipt a confirmed write adds to the reply; a
  // plain Approved (older client) leaves the card asking.
  const created = $derived(proposal !== null && hasReceipt(events, latestReply(card).id, ownerPubkey))
  const verdict = $derived(proposal !== null && decision === 'approved' && !created ? null : decision)
  const superseded = $derived(
    action !== null && latestRequestId !== null && latestRequestId !== latestReply(card).id,
  )
  const askable = $derived(
    action !== null && verdict === null && !created && !superseded && canApprove && ondecide !== undefined,
  )

  let busy = $state(false)
  let error = $state<string | null>(null)
  let showNote = $state(false)
  let note = $state('')

  async function decide(next: ApprovalDecision) {
    if (!ondecide || busy) return
    busy = true
    error = null
    try {
      await ondecide(next, next === 'denied' && note.trim() ? note.trim() : undefined)
      showNote = false
      note = ''
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    }
    busy = false
  }
</script>

<section class="progress" style="--progress:{toneFill(tone)}" data-testid="progress-{latestReply(card).id}">
  <header>
    <span class="state" style="color:{toneInk(tone)}">{PROGRESS_LABEL[card.state]}</span>
    {#if earlier.length}
      <button class="link small" onclick={() => (showEarlier = !showEarlier)}>
        {showEarlier ? 'Hide earlier' : `${earlier.length} earlier ${earlier.length === 1 ? 'update' : 'updates'}`}
      </button>
    {/if}
  </header>
  {@render row(latestReply(card))}
  {#if action}
    <div class="approval" data-testid="approval-{latestReply(card).id}">
      {#if created}<span class="verdict approved" data-testid="approval-approved">Routine created</span
        >{:else if verdict === 'approved'}<span class="verdict approved" data-testid="approval-approved">Approved</span
        >{:else if verdict === 'denied'}<span class="verdict denied" data-testid="approval-denied">Denied</span
        >{:else if superseded}<span class="muted small">Superseded by a newer request.</span
        >{:else}
        <div class="ask">
          <span class="state" style="color:{toneInk(tone)}">{proposal ? 'Routine' : 'Approval'}</span>
          {#if proposal}<span class="action" data-testid="routine-proposal">{proposalSummary(proposal, card.agent)}</span
            >{:else}<span class="action">{action}</span>{/if}
        </div>
        {#if problem}<div class="small error" data-testid="routine-problem">Hive won't create this routine: {problem}</div
          >{:else if decision === 'approved'}<div class="small muted" data-testid="routine-not-made">Approved, but no routine was made yet.</div>{/if}
        {#if askable}
          <div class="buttons">
            {#if !problem}<button class="btn primary" data-testid="approve" disabled={busy} onclick={() => decide('approved')}
                >{proposal ? 'Create routine' : 'Approve'}</button
              >{/if}
            {#if showNote}
              <input
                class="note"
                data-testid="deny-note"
                placeholder="Why? (optional)"
                aria-label="Reason (optional)"
                bind:value={note}
                disabled={busy}
              />
              <button class="btn" data-testid="deny-send" disabled={busy} onclick={() => decide('denied')}>Send</button>
              <button class="btn" disabled={busy} onclick={() => (showNote = false)}>Cancel</button>
            {:else}
              <button class="btn" data-testid="deny" disabled={busy} onclick={() => (showNote = true)}>Deny</button>
            {/if}
          </div>
        {/if}
        {#if error}<div class="small error">{error}</div>{/if}
      {/if}
    </div>
  {/if}
  {#if showEarlier}
    {#each earlier as event (event.id)}<div class="earlier">{@render row(event)}</div>{/each}
  {/if}
</section>

<style>
  .progress { display: flex; flex-direction: column; gap: 8px; padding: 8px; border: 2px solid color-mix(in srgb, var(--progress) 70%, transparent); border-radius: 20px; }
  header { display: flex; align-items: center; gap: 12px; }
  .state { background: var(--progress); border-radius: 999px; padding: 2px 10px; font-size: 0.8em; font-weight: 700; }
  .link { background: none; border: none; padding: 0; color: var(--accent); cursor: pointer; }
  .earlier { opacity: 0.85; }
  .approval { display: flex; flex-direction: column; gap: 8px; border-top: 1px solid color-mix(in srgb, var(--progress) 40%, transparent); padding-top: 8px; }
  .ask { display: flex; align-items: baseline; gap: 10px; }
  .action { font-weight: 600; }
  .buttons { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .note { flex: 1; min-width: 160px; border: 1px solid color-mix(in srgb, var(--progress) 40%, transparent); border-radius: 999px; padding: 6px 12px; background: transparent; color: inherit; }
  .verdict { align-self: flex-start; border-radius: 999px; padding: 2px 10px; font-size: 0.8em; font-weight: 700; }
  .verdict.approved { background: color-mix(in srgb, #14612a 18%, transparent); color: #14612a; }
  .verdict.denied { background: color-mix(in srgb, #7a1c1c 14%, transparent); color: #7a1c1c; }
</style>

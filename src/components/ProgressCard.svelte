<script lang="ts">
  import type { Snippet } from 'svelte'
  import { PROGRESS_LABEL, latestReply, normalizeProgressState, progressTone, type ProgressCard } from '../lib/progress'
  import type { ApprovalDecision } from '../lib/approvals'
  import { proposalProblem, proposalSummary } from '../lib/routineProposal'
  import { toneFill, toneInk } from '../lib/tone'
  import type { ThreadEvent } from '../lib/types'

  // Owner request (2026-10-15): an agent's replies to one ask in a single card. The newest
  // reply sits on top under the state from hive-api; earlier replies open on click.
  // Owner request (2026-11-17, approval cards): hive-api parses the Approve: line,
  // recorded decision, superseding state, and routine proposal; the card draws them
  // and still re-checks routine safety on device before signing.
  let {
    card,
    row,
    ownerPubkey,
    canApprove = false,
    ondecide,
  }: {
    card: ProgressCard
    row: Snippet<[ThreadEvent]>
    ownerPubkey?: string | null
    /** This device can sign the owner's reply. */
    canApprove?: boolean
    ondecide?: (decision: ApprovalDecision, note?: string) => Promise<void>
  } = $props()

  let showEarlier = $state(false)
  const cardState = $derived(normalizeProgressState(card.state))
  const tone = $derived(progressTone(cardState))
  const earlier = $derived(card.replies.slice(0, -1).reverse())
  const approval = $derived(card.approval ?? null)
  const action = $derived(approval?.action ?? null)
  const decision = $derived(approval?.decision ?? null)
  // Routines from chat (2026-11-23): a proposal's Approve creates the routine.
  const proposal = $derived(approval?.routine ?? null)
  const problem = $derived(
    proposal ? (proposal.problem ?? proposalProblem(proposal, latestReply(card).pubkey, ownerPubkey)) : null,
  )
  // "Routine created" needs the receipt a confirmed write adds to the reply; a
  // plain Approved (older client) leaves the card asking.
  const created = $derived(proposal?.created === true)
  const verdict = $derived(proposal !== null && decision === 'approved' && !created ? null : decision)
  const superseded = $derived(approval?.superseded === true)
  const askable = $derived(
    action !== null && verdict === null && !created && !superseded && canApprove && ondecide !== undefined,
  )

  let busy = $state(false)
  let error = $state<string | null>(null)
  let showNote = $state(false)
  let note = $state('')

  function cancelDeny() {
    showNote = false
    note = ''
  }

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
    <span class="state" style="color:{toneInk(tone)}">{PROGRESS_LABEL[cardState]}</span>
    {#if earlier.length}
      <button type="button" class="link small" onclick={() => (showEarlier = !showEarlier)}>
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
          {#if showNote}
            <form class="buttons" onsubmit={(e) => { e.preventDefault(); void decide('denied') }}>
              <input
                class="note"
                data-testid="deny-note"
                placeholder="Why? (optional)"
                aria-label="Reason (optional)"
                bind:value={note}
                disabled={busy}
              />
              <button type="submit" class="btn" data-testid="deny-send" disabled={busy}>Send</button>
              <button type="button" class="btn" data-testid="deny-cancel" disabled={busy} onclick={cancelDeny}>Cancel</button>
            </form>
          {:else}
            <div class="buttons">
              {#if !problem}<button type="button" class="btn primary" data-testid="approve" disabled={busy} onclick={() => decide('approved')}
                  >{proposal ? 'Create routine' : 'Approve'}</button
                >{/if}
              <button type="button" class="btn" data-testid="deny" disabled={busy} onclick={() => (showNote = true)}>Deny</button>
            </div>
          {/if}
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
  .verdict.approved { background: color-mix(in srgb, var(--green-ink) 18%, transparent); color: var(--green-ink); }
  .verdict.denied { background: color-mix(in srgb, var(--red-ink) 16%, transparent); color: var(--red-ink); }
</style>

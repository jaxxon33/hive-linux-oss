import { createRawSnippet } from 'svelte'
import { compile } from 'svelte/compiler'
import { render } from 'svelte/server'
import { describe, expect, it } from 'vitest'
import type { ProgressCard as ProgressCardData } from '../lib/progress'
import type { ThreadEvent } from '../lib/types'
import ProgressCard from './ProgressCard.svelte'
import progressCardSrc from './ProgressCard.svelte?raw'

const reply: ThreadEvent = {
  id: 'e1',
  label: 'Sol',
  pubkey: 'a'.repeat(64),
  content: 'Ready to ship',
  createdAt: '2026-10-15T03:00:00Z',
  mentionsOwner: true,
}

const row = createRawSnippet<[ThreadEvent]>((event) => ({
  render: () => `<p>${event().content}</p>`,
}))

function renderCard(card: ProgressCardData, canApprove = true) {
  return render(ProgressCard, {
    props: {
      card,
      row,
      ownerPubkey: 'b'.repeat(64),
      canApprove,
      ondecide: async () => {},
    },
  }).body
}

describe('ProgressCard parity', () => {
  it('compiles cleanly, hides Approve while entering a Deny note, clears draft note on Cancel, and uses theme verdict tokens', () => {
    const compiled = compile(progressCardSrc, { filename: 'ProgressCard.svelte', generate: 'client' })
    expect(compiled.warnings).toEqual([])
    expect(compiled.css?.code).toContain('var(--green-ink)')
    expect(compiled.css?.code).toContain('var(--red-ink)')
    expect(compiled.css?.code).not.toContain('#14612a')
    expect(compiled.css?.code).not.toContain('#7a1c1c')

    // Approve button only appears in the {:else} branch when showNote is false.
    const showNoteIdx = progressCardSrc.indexOf('{#if showNote}')
    const elseIdx = progressCardSrc.indexOf('{:else}', showNoteIdx)
    const approveIdx = progressCardSrc.indexOf('data-testid="approve"')
    expect(showNoteIdx).toBeGreaterThan(-1)
    expect(elseIdx).toBeGreaterThan(showNoteIdx)
    expect(approveIdx).toBeGreaterThan(elseIdx)

    // Cancel clears draft note along with closing the deny form.
    expect(progressCardSrc).toContain('function cancelDeny()')
    expect(progressCardSrc).toContain("note = ''")
    expect(progressCardSrc).toContain('data-testid="deny-cancel"')
  })

  it('renders askable approval actions, verdicts, and unknown state safely', () => {
    const askHtml = renderCard({
      agent: 'Sol',
      replies: [reply],
      state: 'review',
      approval: { action: 'deploy build', decision: null, superseded: false },
    })
    expect(askHtml).toContain('data-testid="approve"')
    expect(askHtml).toContain('data-testid="deny"')
    expect(askHtml).not.toContain('data-testid="deny-note"')

    const approvedHtml = renderCard({
      agent: 'Sol',
      replies: [reply],
      state: 'done',
      approval: { action: 'deploy build', decision: 'approved', superseded: false },
    })
    expect(approvedHtml).toContain('data-testid="approval-approved"')
    expect(approvedHtml).toContain('Approved')

    const unknownStateHtml = renderCard({
      agent: 'Sol',
      replies: [reply],
      state: 'futureState' as ProgressCardData['state'],
      approval: null,
    })
    expect(unknownStateHtml).toContain('In progress')
  })
})

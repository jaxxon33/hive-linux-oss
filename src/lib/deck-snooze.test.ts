import { describe, expect, it } from 'vitest'
import deckSrc from '../components/Deck.svelte?raw'
import threadSrc from '../components/Thread.svelte?raw'

describe('Deck Snooze mobile bottom sheet parity', () => {
  it('uses the shared .snooze-menu class without inline top/left overrides so mobile sheet CSS takes effect', () => {
    expect(threadSrc).toContain('class="menu snooze-menu" role="menu"')
    expect(deckSrc).toContain('class="menu snooze-menu" role="menu" data-testid="deck-snooze-menu"')
    expect(deckSrc).not.toMatch(/role="menu"[^>]*style="[^"]*top:\s*100%/)
  })

  it('layers the dismiss scrim beneath .menu without hoisting .deck-actions above it', () => {
    expect(deckSrc).toContain('class="snooze-dismiss"')
    expect(deckSrc).toContain('data-testid="snooze-dismiss"')
    expect(deckSrc).toMatch(/\.snooze-dismiss\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0;[^}]*z-index:\s*4;/s)
    expect(deckSrc).not.toMatch(/\.deck-actions\s*\{[^}]*z-index:/)
    expect(deckSrc).toMatch(
      /@media\s*\(max-width:\s*600px\)\s*\{[\s\S]*?\.snooze-dismiss\s*\{[^}]*background:\s*rgba\(17,\s*17,\s*27,\s*0\.4\);/,
    )
  })

  it('offers Cancel in the Snooze sheet and inside Set time…', () => {
    expect(deckSrc).toContain('data-testid="snooze-cancel"')
    expect(deckSrc).toContain('data-testid="snooze-time-picker"')
    expect(deckSrc).toContain('data-testid="snooze-time-cancel">Cancel</button>')
    expect(deckSrc).toContain('data-testid="snooze-time-confirm">Snooze</button>')
  })

  it('closes the Snooze sheet if the card disappears or triage permission drops', () => {
    expect(deckSrc).toContain('if (showSnooze && (!card || !hive.canTriage))')
  })
})

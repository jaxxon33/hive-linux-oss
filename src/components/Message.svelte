<script lang="ts">
  import { openUrl } from '@tauri-apps/plugin-opener'
  import { agentHue } from '../lib/agent-colour'
  import { relative } from '../lib/dates'
  import { isOwner } from '../lib/progress'
  import { blocks, extractImages, inlineSegments, sameName, stripImageRefs, openMessageLink, withMentions } from '../lib/text'
  import type { ThreadEvent } from '../lib/types'
  import DriveVideo from './DriveVideo.svelte'
  import Shot from './Shot.svelte'
  import TvIcon from './TvIcon.svelte'
  import { tvItems } from '../lib/displays'
  import { phone } from '../lib/phone'
  import { hive } from '../lib/store.svelte'
  import { voice } from '../lib/voice/audio'
  import { replies } from '../lib/voice/replies.svelte'
  import { driveLinks } from '../lib/drive'

  let {
    event,
    rootId,
    mentionNames,
    ownerPubkey = null,
    ownerName = null,
    mediaHost,
    now,
    highlight = false,
  }: { event: ThreadEvent; rootId: string; mentionNames: string[]; ownerPubkey?: string | null; ownerName?: string | null; mediaHost: string | null; now: number; highlight?: boolean } = $props()

  const shots = $derived(mediaHost === null ? [] : extractImages(event.content, event.images, mediaHost))
  const videos = $derived(driveLinks(event.content))
  // Agents get buzz-ui's identity colour (chat-display.ts agentMessageTone); the owner's posts stay neutral.
  const owner = $derived(isOwner(event, ownerPubkey))
  const hue = $derived(!owner && event.pubkey ? agentHue(event.pubkey) : null)
  const parts = $derived(blocks(stripImageRefs(event.content, shots).trim()))
  const inline = (text: string) => withMentions(inlineSegments(text), mentionNames)

  /** What in this post a TV could show; worked out only when there is a TV. */
  const forTv = $derived(hive.displays?.displays.length ? tvItems(shots, videos, inlineSegments(event.content)) : [])

  /** Reads the message aloud, where the phone can. */
  const canRead = $derived(!!voice() && !!event.content.trim())

  let copied = $state(false)
  function copy() {
    phone()?.copy(event.content.trim())
    copied = true
    setTimeout(() => (copied = false), 1500)
  }

  function open(e: MouseEvent, href: string) {
    e.preventDefault()
    openMessageLink(href, {
      openThread: (target) => hive.openThread({ rootId: target }),
      openExternal: (url) => void openUrl(url),
    })
  }
</script>

<article class="message" class:owner-mention={event.mentionsOwner} class:agent={hue !== null} class:hit={highlight} data-event={event.id}
  style={hue === null ? undefined : `--agent-fill:hsl(${hue} 70% 45% / 0.14);--agent-border:hsl(${hue} 75% var(--agent-border-l) / 0.5);--agent-bright:hsl(${hue} 75% var(--agent-bright-l))`}>
  <header>
    <span class="author" class:me={owner}>{event.label}</span>
    <span class="muted small">{relative(event.createdAt, now)}</span>
    {#if phone()}
      <button class="tool" aria-label={copied ? 'Copied' : 'Copy message'} data-testid="copy-message" onclick={copy}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{#if copied}<path d="m5 13 4 4L19 7" />{:else}<rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h8" />{/if}</svg>
      </button>
    {/if}
    {#if canRead}
      <button class="tool" aria-label="Read aloud" data-testid="read-aloud" onclick={() => replies.read(event)}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4zM16.5 8.5a5 5 0 0 1 0 7M19 6a9 9 0 0 1 0 12" /></svg>
      </button>
    {/if}
    {#if forTv.length}
      <button class="tool" aria-label="Show on TV" title="Show on TV" data-testid="show-on-tv" onclick={() => (hive.modal = { kind: 'tv', rootId, items: forTv })}><TvIcon /></button>
    {/if}
  </header>
  {#snippet rich(text: string)}{#each inline(text) as s}{#if s.type === 'text'}{s.text}{:else if s.type === 'bold'}<strong>{s.text}</strong>{:else if s.type === 'italic'}<em>{s.text}</em>{:else if s.type === 'code'}<code>{s.text}</code>{:else if s.type === 'link'}<a href={s.href} onclick={(e) => open(e, s.href)}>{s.text}</a>{:else}<span class="mention" class:me={!!ownerName && sameName(s.name, ownerName)}>{s.text}</span>{/if}{/each}{/snippet}
  <div class="body">
    {#each parts as b}
      {#if b.type === 'para'}
        <p>{@render rich(b.text)}</p>
      {:else if b.type === 'list'}
        {#if b.ordered}
          <ol start={b.start}>{#each b.items as item}<li>{@render rich(item)}</li>{/each}</ol>
        {:else}
          <ul>{#each b.items as item}<li>{@render rich(item)}</li>{/each}</ul>
        {/if}
      {:else}
        <div class="table-wrap">
          <table>
            <thead><tr>{#each b.header as cell, k}<th style:text-align={b.align[k]}>{@render rich(cell)}</th>{/each}</tr></thead>
            <tbody>{#each b.rows as row}<tr>{#each row as cell, k}<td style:text-align={b.align[k]}>{@render rich(cell)}</td>{/each}</tr>{/each}</tbody>
          </table>
        </div>
      {/if}
    {/each}
  </div>
  {#if shots.length}
    <div class="shots">
      {#each shots as url (url)}<Shot {rootId} {url} />{/each}
    </div>
  {/if}
  {#if videos.length}
    <div class="drive-videos" class:many={videos.length > 2}>
      {#each videos as url (url)}<DriveVideo {rootId} {url} />{/each}
    </div>
  {/if}
</article>

<style>
  header .tool { margin-left: auto; padding: 4px 8px; background: none; border: 0; border-radius: 8px; color: var(--muted); }
  header .tool + .tool { margin-left: 0; }
  .tool:hover { color: inherit; }
  .tool:focus-visible { outline: 2px solid var(--accent); }
</style>

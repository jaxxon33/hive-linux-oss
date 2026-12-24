<script lang="ts" module>
  import { api } from '../lib/api'
  import { hive } from '../lib/store.svelte'
  import { sniffImageType } from '../lib/text'

  const cache = new Map<string, Promise<string>>()

  let cacheEpoch = -1
  function load(root: string, url: string, thumb: boolean, epoch: number): Promise<string> {
    if (epoch !== hive.connectionEpoch || hive.switching) return Promise.reject(new Error('The server changed.'))
    if (cacheEpoch !== epoch) {
      for (const value of cache.values()) void value.then(URL.revokeObjectURL).catch(() => {})
      cache.clear(); cacheEpoch = epoch
    }
    const key = `${epoch}|${hive.server}|${root}|${url}|${thumb}`
    let hit = cache.get(key)
    if (!hit) {
      hit = api.media(root, url, thumb).then((buf) => {
        if (epoch !== hive.connectionEpoch || hive.switching) throw new Error('The server changed.')
        const bytes = new Uint8Array(buf)
        return URL.createObjectURL(new Blob([bytes], { type: sniffImageType(bytes) }))
      })
      hit.catch(() => cache.delete(key))
      cache.set(key, hit)
    }
    return hit
  }
</script>

<script lang="ts">
  import { errorMessage } from '../lib/api'
  import Modal from './Modal.svelte'
  import ZoomImage from './ZoomImage.svelte'
  import { phone } from '../lib/phone'

  const openedConnection = hive.connectionEpoch
  let { rootId, url }: { rootId: string; url: string } = $props()

  let src = $state<string | null>(null)
  let failed = $state<string | null>(null)
  let full = $state<string | null>(null)
  let opening = $state(false)
  let saving = $state(false)
  let saved = $state<string | null>(null)

  async function save(share = false) {
    saving = true
    saved = null
    try {
      if (openedConnection !== hive.connectionEpoch || hive.switching) throw new Error('The server changed.')
      const where = await api.mediaSave(rootId, url)
      const android = phone()
      if (share) {
        if (!android?.sharePhoto(where)) throw new Error('this phone could not open the photo.')
      } else {
        const folder = android ? android.savePhoto(where) : where
        if (!folder) throw new Error('this phone did not accept the photo. Try Share.')
        saved = `Saved to ${folder}`
      }
    } catch (e) {
      saved = `Couldn't ${share ? 'share' : 'save'}: ${errorMessage(e)}`
    }
    saving = false
  }

  $effect(() => {
    src = null
    failed = null
    // Thumbnail first; many uploads have none, so fall back to the original.
    load(rootId, url, true, openedConnection)
      .catch(() => load(rootId, url, false, openedConnection))
      .then((u) => (src = u))
      .catch((e) => (failed = errorMessage(e)))
  })

  async function openFull() {
    opening = true
    try {
      full = await load(rootId, url, false, openedConnection)
    } catch (e) {
      failed = errorMessage(e)
    }
    opening = false
  }
</script>

{#if src}
  <button type="button" onclick={openFull} aria-label="Open screenshot" disabled={opening}>
    <img {src} alt="Screenshot" />
  </button>
{:else}
  <div class="shot-placeholder" title={failed ?? ''}>{failed ? 'Image unavailable' : 'Loading…'}</div>
{/if}

{#if full}
  <Modal title="Screenshot" wide onclose={() => ((full = null), (saved = null))}>
    {#snippet actions()}
      {#if hive.displays?.displays.length}
        <button class="btn" data-testid="image-on-tv" onclick={() => { full = null; hive.modal = { kind: 'tv', rootId, items: [{ kind: 'image', url, label: 'Picture' }] } }}>Show on TV</button>
      {/if}
      {#if phone()}<button class="btn" data-testid="share-photo" onclick={() => save(true)} disabled={saving}>Share</button>{/if}
      <button class="btn" onclick={() => save()} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
    {/snippet}
    {#if saved}<p class="muted">{saved}</p>{/if}
    <div class="lightbox"><ZoomImage src={full} alt="Screenshot" /></div>
  </Modal>
{/if}

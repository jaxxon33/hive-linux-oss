<script lang="ts" module>
  // One video plays at a time.
  let current: HTMLVideoElement | null = null
  function playing(e: Event) {
    const video = e.currentTarget as HTMLVideoElement
    if (current && current !== video) current.pause()
    current = video
  }
</script>

<script lang="ts">
  import { onDestroy } from 'svelte'
  import { api } from '../lib/api'
  import { type DriveVideo, videoSrc, videoTitle } from '../lib/drive'
  import { hive } from '../lib/store.svelte'

  // Drive links Hive API can't play (not a video, folder not shared, older
  // server) render nothing: the link in the post text is enough.
  let { rootId, url }: { rootId: string; url: string } = $props()

  const openedConnection = hive.connectionEpoch
  const stale = () => openedConnection !== hive.connectionEpoch || hive.switching
  let video = $state<DriveVideo | null>(null)
  let poster = $state<string | null>(null)
  let src = $state<string | null>(null)
  let starting = $state(false)
  let failure = $state<string | null>(null)
  /** Why the last attempt failed, for tests and bug reports. */
  let reason = $state<string | null>(null)

  $effect(() => {
    const [root, link] = [rootId, url]
    api.driveVideo(root, link)
      .then(async (found) => {
        if (stale()) return
        video = found
        const bytes = await api.drivePoster(root, link)
        if (stale()) return
        poster = URL.createObjectURL(new Blob([new Uint8Array(bytes)]))
      })
      .catch(() => {})
  })

  onDestroy(() => {
    if (poster) URL.revokeObjectURL(poster)
  })

  async function play() {
    starting = true
    failure = null
    reason = null
    try {
      // Ask again: the post may have been on screen longer than its ticket lasts.
      const fresh = await api.driveVideo(rootId, url)
      if (stale()) return
      src = videoSrc(fresh.ticket)
    } catch (e) {
      reason = `lookup: ${e instanceof Error ? e.message : String(e)}`
      failure = "Couldn't play this video. Try again."
    }
    starting = false
  }

  function failed(e: Event) {
    const error = (e.currentTarget as HTMLVideoElement).error
    const code = error?.code
    reason = `media error ${code ?? '?'}: ${error?.message ?? ''}`
    src = null
    failure = code === 4 ? "This device can't play this video. Open the link instead." : "Couldn't play this video. Try again."
  }
</script>

{#if video}
  <figure class="drive-video" data-error={failure === null ? undefined : (reason ?? failure)}>
    <div class="frame">
      {#if src}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video {src} poster={poster ?? undefined} controls autoplay playsinline preload="metadata" data-testid="drive-video-player"
          onplay={playing} onerror={failed}></video>
      {:else}
        <button type="button" class="cover" onclick={play} disabled={starting} aria-label={`Play ${videoTitle(video.name)}`} data-testid="drive-video-play">
          {#if poster}<img src={poster} alt="" />{/if}
          <span class="play" aria-hidden="true">{starting ? '…' : '▶'}</span>
        </button>
      {/if}
    </div>
    <figcaption class="muted small" title={video.name}>{failure ?? videoTitle(video.name)}</figcaption>
  </figure>
{/if}

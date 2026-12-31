<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import { openUrl } from '@tauri-apps/plugin-opener'
  import { api as serverApi, errorMessage } from '../lib/api'
  import { ageLabel, canResume, desktopIdentity, emptyFrame, frameAge, holderLine, nextFrame, resumeSummary, shownFrameCurrent, statusWarnings, stopSummary } from '../lib/desktop'
  import { hive } from '../lib/store.svelte'
  import { bindConnection } from '../lib/connection'
  import { web } from '../lib/platform'
  const openedConnection = hive.connectionEpoch
  const api = bindConnection(serverApi, () => !hive.switching && openedConnection === hive.connectionEpoch)

  let shown = $state(emptyFrame())
  let shownFence = $state(-1)
  let now = $state(performance.now())
  let url = $state<string | null>(null)
  let result = $state<string | null>(null)
  let busy = $state(false)
  let controlLaunching = $state(false)
  let confirmResume = $state(false)
  let stopped = false
  let frameTicket = 0

  function replaceUrl(next: string | null) {
    if (url) URL.revokeObjectURL(url)
    url = next
  }

  function jpegUrl(b64: string | null): string | null {
    if (!b64) return null
    const bin = atob(b64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }))
  }

  function clearPicture() {
    shown = emptyFrame()
    replaceUrl(null)
  }

  async function tick() {
    const ticket = ++frameTicket
    const fresh = await hive.refreshDesktop()
    if (stopped || document.hidden || busy || ticket !== frameTicket) return
    if (!hive.desktop) { clearPicture(); return }
    if (!fresh) return
    const fence = hive.desktopFence
    const server = hive.server
    const startedAt = performance.now()
    const current = () => !stopped && !document.hidden && !busy && ticket === frameTicket && fence === hive.desktopFence && server === hive.server
    try {
      const frame = await api.desktopFrame()
      if (!current()) return
      now = performance.now()
      // Include the bridge/HTTP round trip as an upper bound on age at receipt.
      if (frame.ageMs != null) frame.ageMs += Math.max(0, now - startedAt)
      const next = nextFrame(shown, hive.desktop, frame, now)
      if (next.jpegBase64 !== shown.jpegBase64 || (!url && next.jpegBase64)) replaceUrl(jpegUrl(next.jpegBase64))
      shown = next
      shownFence = fence
    } catch {
      if (!current()) return
      const retained = shownFence === fence && shown.identity === desktopIdentity(hive.desktop) ? shown : emptyFrame()
      shown = { ...retained, identity: desktopIdentity(hive.desktop), note: 'Picture unavailable. Stop still works.' }
      shownFence = fence
    }
  }

  onMount(() => {
    document.querySelector<HTMLButtonElement>('[data-testid="desktop-stop"]')?.focus()
    const clock = setInterval(() => { if (!document.hidden) now = performance.now() }, 250)
    const visibility = () => {
      frameTicket++
      clearPicture()
      now = performance.now()
    }
    document.addEventListener('visibilitychange', visibility)
    const loop = async () => {
      while (!stopped) {
        if (!document.hidden && !busy) await tick()
        await new Promise((resolve) => setTimeout(resolve, 1000))
      }
    }
    void loop()
    return () => { clearInterval(clock); document.removeEventListener('visibilitychange', visibility) }
  })

  onDestroy(() => {
    stopped = true
    frameTicket++
    replaceUrl(null)
  })

  async function stopDesktop() {
    if (busy) return
    busy = true
    frameTicket++
    clearPicture()
    const control = hive.beginDesktopControl()
    confirmResume = false
    result = null
    try {
      result = stopSummary(await api.desktopStop())
    } catch (e) {
      result = errorMessage(e)
    } finally {
      hive.endDesktopControl(control)
      busy = false
    }
    await hive.refreshDesktop()
  }

  async function resume() {
    const status = hive.desktop
    if (busy || !canResume(status, hive.signing.saved) || !status?.epoch || typeof status.gen !== 'number') return
    busy = true
    frameTicket++
    clearPicture()
    const control = hive.beginDesktopControl()
    confirmResume = false
    result = null
    try {
      result = resumeSummary(await api.desktopResume(status.epoch, status.gen))
    } catch (e) {
      result = errorMessage(e)
    } finally {
      hive.endDesktopControl(control)
      busy = false
    }
    await hive.refreshDesktop()
  }

  async function secureControl() {
    if (busy || controlLaunching) return
    controlLaunching = true
    result = null
    try { await openUrl(await api.desktopSecureControl()); result = 'Secure control opened in your browser.' }
    catch (e) { result = errorMessage(e) }
    finally { controlLaunching = false }
  }

  const line = $derived(hive.desktop ? holderLine(hive.desktop) : 'Desktop')
  const age = $derived(ageLabel(frameAge(shown, now)))
  const pictureCurrent = $derived(!busy && !hive.desktopError && shownFence === hive.desktopFence && shownFrameCurrent(shown, hive.desktop, now))
  const sameIdentity = $derived(shown.identity === desktopIdentity(hive.desktop) && shownFence === hive.desktopFence)
  const expired = $derived(!!shown.jpegBase64 && sameIdentity && !shownFrameCurrent(shown, hive.desktop, now))
  const warnings = $derived(statusWarnings(hive.desktop))
</script>

<div class="screen">
  <div class="row">
    <button class="btn" onclick={() => hive.back()}>← Back</button>
    <h1 class="title">{line}</h1>
  </div>
  <div class="row controls">
    <button class="stop" data-testid="desktop-stop" disabled={busy} onclick={stopDesktop}>Stop</button>
    {#if !web && hive.desktop?.control_origin && hive.signing.saved}
      <button class="btn" data-testid="desktop-secure-control" disabled={busy || controlLaunching} onclick={secureControl}>Secure control…</button>
    {/if}
    {#if canResume(hive.desktop, hive.signing.saved)}
      <button class="btn" data-testid="desktop-resume" disabled={busy} onclick={() => (confirmResume = true)}>Resume</button>
    {/if}
  </div>
  <div class="stage">
    {#if pictureCurrent && url}
      <img src={url} alt="Agent desktop" class:dim={hive.desktop?.state === 'stopped'} data-testid="desktop-frame" />
      {#if hive.desktop?.state === 'stopped'}<div class="banner">Stopped</div>{/if}
    {:else}
      <div class="muted">{hive.desktopError ? 'Desktop unavailable.' : expired ? 'Picture is out of date. Waiting for a fresh picture.' : sameIdentity && shown.note ? shown.note : 'Waiting for a picture…'}</div>
    {/if}
  </div>
  <div class="details" aria-live="polite">
    {#if age && sameIdentity}<div class="small muted">{age}</div>{/if}
    {#if sameIdentity && shown.note}<div class="small muted">{shown.note}</div>{/if}
    {#if hive.desktopError}<div role="status">{hive.desktopError}</div>{/if}
    {#each warnings as warning}<div class="warning" role="status">{warning}</div>{/each}
    {#if hive.desktop?.state === 'stopped' && hive.desktop.resume_available !== true}
      <div class="small muted">{hive.desktop.control_origin ? 'Use Secure control to start the desktop or enter private details.' : 'The owner resumes on the desktop host.'}</div>
    {/if}
    {#if confirmResume && canResume(hive.desktop, hive.signing.saved)}
      <div class="card" role="alertdialog">
        <div>Resume the desktop? This starts it again. Stop stays one tap.</div>
        <div class="row">
          <button class="btn primary" onclick={resume}>Resume</button>
          <button class="btn" onclick={() => (confirmResume = false)}>Cancel</button>
        </div>
      </div>
    {/if}
    {#if result}<div role="status">{result}</div>{/if}
  </div>
</div>

<style>
  .screen { overflow: hidden; }
  .row { flex-shrink: 0; }
  .title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .details { overflow: auto; min-height: 0; flex-shrink: 1; }
  .warning { color: var(--red-ink); }
  .stage {
    position: relative;
    flex: 1;
    min-height: 80px;
    display: grid;
    place-items: center;
    background: var(--message);
    border-radius: 16px;
    overflow: hidden;
  }
  img { max-width: 100%; max-height: 100%; object-fit: contain; }
  img.dim { opacity: 0.35; }
  .banner { position: absolute; font-size: 28px; font-weight: 700; }
  .stop {
    background: var(--red);
    color: var(--dark);
    border: 0;
    border-radius: 10px;
    font-weight: 700;
    font-size: 18px;
    padding: 12px 28px;
  }
  .stop:focus-visible { outline: 3px solid white; outline-offset: 3px; }
  .stop:disabled { opacity: 0.6; }
</style>

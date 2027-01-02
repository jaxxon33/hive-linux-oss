<script lang="ts">
  import { onMount } from 'svelte'
  import { api, errorMessage } from '../lib/api'
  import { allowThisDevice, cleanCode, type Display } from '../lib/displays'
  import { hive } from '../lib/store.svelte'

  /** Every TV: what is on it, a box to send a link, off or stop, and adding one. */
  let link = $state('')
  let target = $state('')
  let code = $state('')
  let name = $state('')
  let adding = $state(false)
  let editing = $state<Display | null>(null)
  let newName = $state('')
  let removing = $state(false)
  let busy = $state(false)
  let result = $state<{ text: string; bad: boolean } | null>(null)

  const displays = $derived(hive.displays?.displays ?? [])
  const chosen = $derived(displays.find((d) => d.id === target) ?? displays[0])

  onMount(() => {
    void hive.refreshDisplays()
    const timer = setInterval(() => { if (!document.hidden) void hive.refreshDisplays() }, 2000)
    return () => clearInterval(timer)
  })

  async function run(work: () => Promise<string>) {
    if (busy) return
    busy = true
    result = null
    try {
      result = { text: await work(), bad: false }
    } catch (e) {
      result = { text: errorMessage(e), bad: true }
    }
    busy = false
    await hive.refreshDisplays()
  }

  const sendLink = () => run(async () => {
    const typed = link.trim()
    const url = /^https?:\/\//i.test(typed) ? typed : `https://${typed}`
    await api.displaysAct(chosen.id, 'show', { url })
    link = ''
    return `Sent to ${chosen.name}.`
  })

  const end = (d: Display) => run(async () => {
    await api.displaysAct(d.id, d.canPower ? 'off' : 'stop', {})
    return d.canPower ? `Turning off ${d.name}…` : `${d.name} cleared.`
  })

  const add = () => run(async () => {
    const clean = cleanCode(code)
    if (!clean) throw new Error('Enter the eight-character code on the display.')
    await api.displaysManage(null, 'add', { code: clean, name: name.trim() })
    const added = name.trim() || 'TV'
    ;[code, name, adding] = ['', '', false]
    return `${added} added.`
  })

  const rename = (d: Display) => run(async () => {
    await api.displaysManage(d.id, 'rename', { name: newName.trim() })
    editing = null
    return 'Renamed.'
  })

  const remove = (d: Display) => run(async () => {
    await api.displaysManage(d.id, 'remove', {})
    editing = null
    return `${d.name} removed.`
  })

  const allow = () => run(() => allowThisDevice(
    () => api.deviceStatus(),
    (id, allowed) => api.devicesSetDisplays(id, allowed),
  ))
</script>

<div class="screen">
  <div class="row">
    <button class="btn" onclick={() => hive.back()}>← Back</button>
    <h1 class="title">TVs</h1>
  </div>
  <div class="scroll list">
    {#if hive.displayAccess === 'locked'}
      <div class="card">
        {#if hive.signing.saved}
          <span>This device isn't allowed to use TVs yet.</span>
          <div class="row">
            <button class="btn primary" disabled={busy} onclick={allow} data-testid="tv-allow">Allow on this device</button>
          </div>
          <span class="small muted">Uses your signing key to turn on “Use TVs” for this device.</span>
        {:else}
          <span>This device isn't allowed to use TVs yet. On a device with your signing key, open Settings, Paired devices, and turn on “Use TVs” for this one.</span>
        {/if}
      </div>
      {#if result}<div class:error={result.bad} role="status" data-testid="tv-result">{result.text}</div>{/if}
    {:else}
      {#each displays as d (d.id)}
        <div class="card tv" data-testid="display-{d.id}">
          <div class="row">
            <div class="text"><b>{d.name}</b><span class="small muted" aria-live="polite">{d.detail}</span></div>
            {#if d.canPower}
              <button class="btn" disabled={busy || d.state === 'offline' || d.state === 'turning_off'} onclick={() => end(d)}>Turn off {d.name}</button>
            {:else if d.showing}
              <button class="btn" disabled={busy} onclick={() => end(d)}>Stop showing</button>
            {/if}
            {#if d.canEdit && hive.signing.saved}
              <button class="btn" onclick={() => { editing = editing?.id === d.id ? null : d; newName = d.name; removing = false }}>Edit</button>
            {/if}
          </div>
          {#if editing?.id === d.id}
            <form class="row" onsubmit={(e) => { e.preventDefault(); void rename(d) }}>
              <input type="text" bind:value={newName} aria-label="Name" maxlength="60" />
              <button class="btn" disabled={busy || !newName.trim()}>Rename</button>
              {#if removing}
                <button type="button" class="btn danger" disabled={busy} onclick={() => remove(d)}>Remove {d.name}?</button>
              {:else}
                <button type="button" class="btn danger" onclick={() => (removing = true)}>Remove</button>
              {/if}
            </form>
          {/if}
        </div>
      {/each}

      {#if displays.length}
        <form class="card" onsubmit={(e) => { e.preventDefault(); void sendLink() }}>
          <b>Send a link</b>
          <div class="row">
            <input type="text" bind:value={link} placeholder="https://…" aria-label="Link" autocomplete="off" autocapitalize="off" spellcheck="false" data-testid="tv-link" />
            {#if displays.length > 1}
              <select value={chosen?.id} onchange={(e) => (target = e.currentTarget.value)} aria-label="Display">
                {#each displays as d (d.id)}<option value={d.id}>{d.name}</option>{/each}
              </select>
            {/if}
            <button class="btn primary" disabled={busy || !link.trim()} data-testid="tv-send">Show on {chosen?.name}</button>
          </div>
          <span class="small muted">Some sites won't load on a TV, or need you to sign in there.</span>
        </form>
      {/if}

      {#if result}<div class:error={result.bad} role="status" data-testid="tv-result">{result.text}</div>{/if}

      {#if hive.signing.saved}
        {#if adding || !displays.length}
          <form class="card" onsubmit={(e) => { e.preventDefault(); void add() }}>
            <b>Add a display</b>
            <span>On the TV or tablet, open <b class="address">{hive.displays?.addUrl ?? ''}</b> in its web browser. It shows a code.</span>
            <div class="row">
              <input type="text" bind:value={code} placeholder="ABCD-EFGH" aria-label="Code on the display" autocomplete="off" autocapitalize="characters" spellcheck="false" data-testid="tv-code" />
              <input type="text" bind:value={name} placeholder="Name, e.g. Kitchen" aria-label="Name" maxlength="60" data-testid="tv-name" />
              <button class="btn primary" disabled={busy || !code.trim()} data-testid="tv-add">Add</button>
            </div>
          </form>
        {:else}
          <div><button class="btn" onclick={() => (adding = true)} data-testid="tv-adding">Add a display</button></div>
        {/if}
      {:else if !displays.length}
        <div class="card">No TVs yet. Add one from a device with your signing key.</div>
      {/if}
    {/if}
  </div>
</div>

<style>
  .list { display: grid; gap: 12px; align-content: start; max-width: 720px; }
  .card { display: grid; gap: 10px; }
  .card .row { flex-wrap: wrap; }
  .text { display: grid; gap: 2px; flex: 1 1 200px; min-width: 0; overflow-wrap: anywhere; }
  .address { overflow-wrap: anywhere; user-select: text; }
  input { flex: 1 1 160px; min-width: 0; }
</style>

<script lang="ts">
  import { trace } from '../lib/thread-trace'
  import { onDestroy, onMount, tick } from 'svelte'
  import HostedAgents from './HostedAgents.svelte'
  import QuotaChips from './QuotaChips.svelte'
  import { api as serverApi, errorMessage, type ServerReview, type PairedDevice, type PairingStart, type Pending } from '../lib/api'
  import { hive } from '../lib/store.svelte'
  import { bindConnection } from '../lib/connection'
  import { android, web } from '../lib/platform'
  import { deviceLabel, waitForApproval } from '../lib/pairing'
  import { notificationState, notificationText, phone } from '../lib/phone'
  const openedConnection = hive.connectionEpoch
  const api = bindConnection(serverApi, () => !hive.switching && openedConnection === hive.connectionEpoch)
  import { APPEARANCES, theme } from '../lib/theme.svelte'
  import { feedback } from '../lib/feedback.svelte'

  // Android's own setting can change while its settings screen is in front.
  let notifications = $state(notificationState())
  function setNotifications(on: boolean) {
    phone()?.setNotifications(on)
    notifications = notificationState()
  }

  // ---- server ----
  let serverInput = $state(hive.refusedAddress ?? hive.server ?? '')
  let serverMsg = $state<string | null>(hive.connectionError ?? hive.connectionNotice)
  let serverErr = $state(!!hive.connectionError)

  async function saveServer() {
    serverMsg = null
    serverErr = false
    try {
      await hive.setServer(serverInput)
      serverInput = hive.server ?? ''
      serverMsg = hive.server ? 'Saved.' : 'Server address cleared.'
    } catch (e) {
      serverMsg = errorMessage(e)
      serverErr = true
    }
  }

  let trust = $state<ServerReview | null>(null)
  let recoverySaved = $state(false)
  async function reviewServer() {
    trust = null; recoverySaved = false
    try { trust = await serverApi.serverReview(serverInput) }
    catch (e) { serverMsg = errorMessage(e); serverErr = true }
  }
  async function trustServer() {
    if (!trust || !recoverySaved) return
    const reviewed = trust; trust = null
    try {
      await serverApi.trustReplacement(reviewed.server, reviewed.current)
      hive.rememberSetupPending(reviewed.server, reviewed.current)
      for (const key of Object.keys(localStorage)) if (key.startsWith(`hive.hosted.create|${reviewed.server}|`)) localStorage.removeItem(key)
      await hive.setServer(reviewed.server)
    } catch (e) { serverMsg = errorMessage(e); serverErr = true }
  }

  // ---- this device's pairing ----
  let pairing = $state<PairingStart | null>(null)
  let pairingError = $state<string | null>(null)
  let pairingRun = 0
  let pairCode = $state<HTMLElement>()

  const pairedText = $derived(
    hive.signing.saved && !hive.device?.paired
      ? 'Your owner key signs posts, Settle and Snooze. Connect to Buzz if your server requires sign-in to read.'
      : hive.device?.paired
      ? hive.device.scope === 'triage'
        ? `Paired as ${hive.device.label ?? 'this device'}: view + settle/snooze.`
        : `Paired as ${hive.device.label ?? 'this device'}: view only.`
      : web
      ? 'Not connected. Get a code here and approve it in a Hive app; this browser can then read, settle and snooze.'
      : 'Buzz access: read-only. Connect to Buzz to enable settle and snooze, or save your signing identity below.',
  )

  async function beginPairing() {
    pairingError = null
    pairing = null
    const run = ++pairingRun
    try {
      const start = await api.pairingStart(deviceLabel())
      if (run !== pairingRun) return
      pairing = start
      await tick()
      pairCode?.scrollIntoView({ block: 'center' })
      const answer = await waitForApproval(() => api.pairingPoll(start.deviceCode), () => run !== pairingRun)
      if (answer === 'stopped') return
      pairing = null
      if (answer === 'expired') pairingError = 'The code expired. Try again.'
      else {
        phone()?.paired()
        await hive.refresh()
      }
    } catch (e) {
      if (run !== pairingRun) return
      pairing = null
      pairingError = errorMessage(e)
    }
  }

  async function disconnect() {
    await api.unpairLocal().catch((e) => (pairingError = errorMessage(e)))
    trace.clear()
    hive.forgetSavedInbox()
    await hive.refresh()
  }

  onDestroy(() => pairingRun++)

  const formatted = (code: string) => (code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code)

  // ---- signing identity ----
  let nsec = $state('')
  let signingMsg = $state<string | null>(null)
  let signingErr = $state(false)
  let signingBusy = $state(false)
  let confirmRemoval = $state(false)

  async function saveKey() {
    // The key is typed once, handed to Rust, and cleared from the field at once.
    const input = nsec
    nsec = ''
    signingBusy = true
    signingMsg = null
    signingErr = false
    try {
      hive.signing = await api.signingSave(input)
      signingMsg = android ? 'Signing identity saved on this phone.' : 'Signing identity saved in the Secret Service.'
    } catch (e) {
      signingMsg = errorMessage(e)
      signingErr = true
    }
    signingBusy = false
  }

  /** The web version: the owner's signing extension signs one sign-in event. */
  async function signIn() {
    signingBusy = true
    signingMsg = null
    signingErr = false
    try {
      hive.signing = await api.signingSave('')
      signingMsg = 'Signed in on this browser for 30 days.'
      await hive.refresh()
      await hive.refreshTelemetry()
      if (code) pairedDevices?.scrollIntoView()
    } catch (e) {
      signingMsg = errorMessage(e)
      signingErr = true
    }
    signingBusy = false
  }

  async function removeKey() {
    confirmRemoval = false
    signingBusy = true
    signingMsg = null
    signingErr = false
    try {
      hive.signing = await api.signingRemove()
      trace.clear()
      signingMsg = web ? 'Signed out.' : 'Signing identity removed from this device.'
      if (web) await hive.refresh()
    } catch (e) {
      signingMsg = errorMessage(e)
      signingErr = true
    }
    signingBusy = false
  }

  // ---- owner device management ----
  // A TV's pairing link (`/hive/?pair=CODE`) fills the code in; it is used once.
  const linkedCode = web ? new URLSearchParams(location.search).get('pair') ?? '' : ''
  if (linkedCode) window.history.replaceState(window.history.state, '', location.pathname + location.hash)
  let pairedDevices = $state<HTMLElement>()
  onMount(() => { if (linkedCode && hive.signing.saved) pairedDevices?.scrollIntoView() })
  let code = $state(/^[A-Za-z0-9-]{8,9}$/.test(linkedCode) ? linkedCode.toUpperCase() : '')
  let scope = $state('triage')
  let pending = $state<Pending | null>(null)
  let checkedCode = $state('')
  let devices = $state<PairedDevice[]>([])
  let desktopView = $state(false)
  let desktopStop = $state(false)
  let devBusy = $state(false)
  let devMsg = $state<string | null>(null)
  let devErr = $state(false)
  let revoking = $state<PairedDevice | null>(null)

  async function op(work: () => Promise<void>) {
    if (devBusy) return
    devBusy = true
    devMsg = null
    devErr = false
    try {
      await work()
    } catch (e) {
      devMsg = errorMessage(e)
      devErr = true
    }
    devBusy = false
  }

  const checkCode = () =>
    op(async () => {
      const normalized = code.toUpperCase().replace(/-/g, '').trim()
      pending = (await api.devicesPreview(normalized)).pending
      checkedCode = normalized
    })
  const approve = () =>
    op(async () => {
      const receipt = await api.devicesApprove(checkedCode, scope, desktopView, scope === 'triage' && desktopStop)
      devMsg = `Approved ${receipt.label}.`
      pending = null
      code = ''
      desktopView = false
      desktopStop = false
      await hive.refresh()
    })
  const saveDesktop = (device: PairedDevice) =>
    op(async () => {
      await api.devicesSetDesktop(device.id, !!device.desktopView, device.scope === 'triage' && !!device.desktopStop)
      if (device.displays !== undefined) await api.devicesSetDisplays(device.id, device.scope === 'triage' && device.displays)
      devMsg = `Access saved for ${device.label}.`
    })
  const listDevices = () =>
    op(async () => {
      devices = (await api.devicesList()).devices
    })
  const revoke = (device: PairedDevice) =>
    op(async () => {
      const receipt = await api.devicesRevoke(device.id)
      devices = devices.filter((d) => d.id !== device.id)
      devMsg = receipt.revoked ? 'Device access revoked.' : 'This device was already revoked.'
      revoking = null
      await hive.refresh()
    })
  let history = $state('')
</script>

{#snippet webSignIn()}
  <section>
    <h2>Sign in</h2>
    <div class="small muted">
      Your key stays in your Nostr signing extension; this page only asks it for signatures. On a computer use Alby or
      nos2x, on iPhone Safari with Nostash. Without one, connect this browser below to read, settle and snooze.
    </div>
    <div class:ok={hive.signing.saved} class:muted={!hive.signing.saved} data-testid="signing-status">
      {hive.signing.saved ? `Signed in as ${hive.signing.pubkey?.slice(0, 12)}…` : 'Not signed in.'}
    </div>
    <div class="row">
      {#if !hive.signing.saved}
        <button class="btn primary" disabled={signingBusy} onclick={signIn} data-testid="sign-in">{signingBusy ? 'Waiting for your extension…' : 'Sign in'}</button>
      {:else}
        <button class="btn danger" disabled={signingBusy} onclick={() => (confirmRemoval = true)}>Sign out…</button>
      {/if}
    </div>
    {#if confirmRemoval}
      <div class="card" role="alertdialog" aria-label="Sign out">
        <div>Sign out of this browser? Unsent drafts here are cleared.</div>
        <div class="row">
          <button class="btn danger" onclick={removeKey}>Sign out</button>
          <button class="btn" onclick={() => (confirmRemoval = false)}>Cancel</button>
        </div>
      </div>
    {/if}
    {#if signingMsg}<div class:error={signingErr} role="status" data-testid="signing-msg">{signingMsg}</div>{/if}
  </section>
{/snippet}

{#snippet thisDevice()}
  <section>
    <h2>{web ? 'Connect without an extension' : 'This device'}</h2>
    <div class="muted">{pairedText}</div>
    {#if hive.device?.paired}
      <div class="row"><button class="btn" onclick={disconnect}>Disconnect from Buzz on this device</button></div>
    {:else if !pairing}
      <div class="row"><button class="btn" onclick={beginPairing}>Connect to Buzz</button></div>
    {/if}
    {#if pairing}
      <div class="card">
        <div class="muted">Enter this code under Paired devices on an approved device to grant access.</div>
        <div class="pair-code" bind:this={pairCode}>{formatted(pairing.userCode)}</div>
        <div class="muted small">Waiting for approval…</div>
      </div>
    {/if}
    {#if pairingError}<div class="error">{pairingError}</div>{/if}
  </section>
{/snippet}

<svelte:document onvisibilitychange={() => (notifications = notificationState())} />
<!-- Android's permission question covers the page without hiding it. -->
<svelte:window onfocus={() => (notifications = notificationState())} />

<div class="screen">
  <div class="row">
    <button class="btn" onclick={() => hive.back()} disabled={hive.needsSetup}>← Back</button>
    <h1 class="title">Settings</h1>
    <button class="btn" disabled={hive.needsSetup} onclick={() => hive.modal = {kind:'restartAgents'}}>Restart an agent…</button>
  </div>
  <div class="scroll">
    <div class="settings">
      {#if hive.needsOwnerSetup}
        <div class="card" role="status" data-testid="setup-gate-notice">
          <div><strong>Server setup required</strong></div>
          <div class="small muted">
            {web
              ? 'This server has not been claimed yet. Claim it from a Hive app on a computer or phone first.'
              : 'This server has not been claimed yet. Finish first-owner setup below before opening Hive.'}
          </div>
          {#if !web}
            <div class="row">
              <button class="btn primary" onclick={() => document.getElementById('server-setup')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>Go to server setup</button>
            </div>
          {/if}
        </div>
      {/if}
      <!-- On the web, sign-in comes first: nothing else works without it. -->
      {#if web}
        {@render webSignIn()}
        {#if !hive.signing.saved}{@render thisDevice()}{/if}
      {/if}
      <section>
        <h2>Server</h2>
        {#if web}
          <div class="small muted">This page works with the server it comes from, {hive.server}.</div>
        {:else}
        <label class="field">Hive backend address
          <input type="url" bind:value={serverInput} placeholder="https://hive.example.com" data-testid="server-url"
            onkeydown={(e) => e.key === 'Enter' && saveServer()} />
        </label>
        <div class="small muted">Use the backend's configured public origin, including its exact scheme and port.</div>
        <div class="row">
          <button class="btn primary" onclick={saveServer} disabled={hive.switching} data-testid="save-server">{hive.switching ? 'Switching…' : 'Save address'}</button>
          {#if serverMsg}<span class:error={serverErr} class:ok={!serverErr}>{serverMsg}</span>{/if}
        </div>
        <button class="btn" disabled={hive.switching || !serverInput} onclick={reviewServer}>Review changed server identity…</button>
        {#if trust}
          <div class="card" role="alertdialog" aria-label="Trust replacement server">
            <p>{trust.server}</p>
            <p class="small">Previous installation: {trust.previous?.installPubkey ?? 'Not pinned'}<br />Previous owner: {trust.previous?.owner ?? 'Unclaimed'}</p>
            <p class="small">New installation: {trust.current.installPubkey ?? 'Private configuration'}<br />New owner: {trust.current.owner ?? 'Unclaimed'}</p>
            <p>Compare these keys with your server administrator. Trusting clears this address's signing key, device access, drafts and pending work on this device. Server data and other addresses stay intact.</p>
            <label><input type="checkbox" bind:checked={recoverySaved} /> I have a separate recovery key and want to clear this device's saved access</label>
            <button class="btn danger" disabled={!recoverySaved} onclick={trustServer}>Trust this server and clear saved access</button><button class="btn" onclick={() => trust = null}>Cancel</button>
          </div>
        {/if}
        {/if}
        <div class="small muted">
          {`Build ${hive.app?.commit ?? '—'} (v${hive.app?.version ?? '—'})`}{hive.backend ? ` · API ${hive.backend.version} (${hive.backend.commit})` : ''}
        </div>
      </section>

      <!-- Setting up takes three steps, in this order: the server, this device, the key. -->
      {#if hive.hasServer && !web}
        {@render thisDevice()}
        <section>
          <h2>Signing identity</h2>
          {#if android}
            <div class="small muted">
              Your nsec is stored encrypted with a key held in the Android Keystore, which never leaves this phone.
              Signing happens in the app's Rust process; this page only hands the key over once. Keep a separate
              recovery copy.
            </div>
          {:else}
            <div class="small muted">
              Your nsec is kept in the Linux Secret Service (gnome-keyring or KeePassXC), never in a file. Signing happens in
              the app's Rust process; this page only hands the key over once. To avoid typing it here, run
              <code>hive-linux import-key</code> in a terminal instead. Keep a separate recovery copy.
            </div>
          {/if}
          {#if hive.signing.saved}
            <div class="ok" data-testid="signing-status">Saved for {hive.signing.pubkey?.slice(0, 12)}…</div>
          {:else}
            <div class="muted" data-testid="signing-status">No signing identity saved.</div>
          {/if}
          <input type="password" bind:value={nsec} placeholder="nsec private key" autocomplete="off" spellcheck="false"
            aria-label="Signing private key" data-testid="nsec" disabled={signingBusy} />
          <div class="row">
            <button class="btn primary" disabled={!nsec || signingBusy} onclick={saveKey} data-testid="save-key">Save signing identity</button>
            <button class="btn danger" disabled={!hive.signing.saved || signingBusy} onclick={() => (confirmRemoval = true)}>Remove signing identity</button>
          </div>
          {#if confirmRemoval}
            <div class="card" role="alertdialog">
              <div>Remove this device's signing key?</div>
              <div class="row">
                <button class="btn danger" onclick={removeKey}>Remove signing identity</button>
                <button class="btn" onclick={() => (confirmRemoval = false)}>Cancel</button>
              </div>
            </div>
          {/if}
          {#if signingMsg}<div class:error={signingErr} role="status" data-testid="signing-msg">{signingMsg}</div>{/if}
        </section>
      {/if}

      <section>
        <h2>Appearance</h2>
        <div class="row" role="group" aria-label="Appearance">
          {#each APPEARANCES as option (option.value)}
            <button class="tile" aria-pressed={theme.appearance === option.value}
              data-testid={`appearance-${option.value}`} onclick={() => (theme.appearance = option.value)}>{option.title}</button>
          {/each}
        </div>
        <div class="small muted">Light is easier to read outdoors.</div>
      </section>

      <section>
        <h2>Sound{feedback.supportsHaptics ? ' & haptics' : ''}</h2>
        <div class="row" role="group" aria-label="Sound and haptics">
          <button class="tile" aria-pressed={feedback.soundsEnabled} data-testid="toggle-sounds"
            onclick={() => (feedback.soundsEnabled = !feedback.soundsEnabled)}>Sounds: {feedback.soundsEnabled ? 'On' : 'Off'}</button>
          {#if feedback.supportsHaptics}
            <button class="tile" aria-pressed={feedback.hapticsEnabled} data-testid="toggle-haptics"
              onclick={() => (feedback.hapticsEnabled = !feedback.hapticsEnabled)}>Haptics: {feedback.hapticsEnabled ? 'On' : 'Off'}</button>
          {/if}
        </div>
        <div class="small muted">
          {#if android}
            Short chimes for your actions and live replies. Follows your phone's ringer mode and never pauses media; toggling on plays a preview.
          {:else}
            Short chimes for your actions and live replies while Hive is open; toggling on plays a preview.
          {/if}
        </div>
      </section>

      {#if notifications}
        <section>
          <h2>Notifications</h2>
          <div class="row">
            <button class="tile" aria-pressed={notifications.on} data-testid="toggle-notifications"
              onclick={() => setNotifications(!notifications?.on)}>Notifications: {notifications.on ? 'On' : 'Off'}</button>
            {#if notifications.on && !notifications.allowed && hive.device?.paired}
              <button class="btn" onclick={() => phone()?.openNotificationSettings()}>Open phone settings</button>
            {/if}
          </div>
          <div class="small muted" data-testid="notification-status">{notificationText(notifications, !!hive.device?.paired)}</div>
        </section>
      {/if}

      {#if hive.hasServer && hive.usageOn}
        <section>
          <h2>Quotas</h2>
          <QuotaChips />
          <div class="small muted">Click a quota for details. Agent tiles show what is left in each agent's pool.</div>
        </section>
      {/if}

      <details ontoggle={(e) => { history = e.currentTarget.open ? trace.report() : '' }}>
        <summary>Thread history</summary>
        <p>Last 100 steps on this device, newest first. Matching codes mean the same thread. No message text.</p>
        <button class="btn" onclick={() => { trace.clear(); history = '' }}>Clear thread history</button>
        <pre style="white-space: pre-wrap; overflow-wrap: anywhere; user-select: text">{history || 'No history.'}</pre>
      </details>

      {#if hive.hasServer}
        <HostedAgents />
        <section bind:this={pairedDevices}>
          <h2>Paired devices</h2>
          <div class="small muted">Approve or revoke other devices (a TV, for example). Each action is signed by your owner key.</div>
          <input type="text" bind:value={code} oninput={() => (pending = null)} placeholder="Pairing code from the TV or device" autocomplete="off" />
          <div class="row">
            <button class="btn" disabled={devBusy || !code} onclick={checkCode}>Check pairing code</button>
            <button class="btn" disabled={devBusy} onclick={listDevices}>Show paired devices</button>
          </div>
          {#if pending}
            <div class="card">
              <div>Approve {pending.label}?</div>
              <select bind:value={scope} onchange={() => { if (scope !== 'triage') desktopStop = false }}>
                <option value="view">View only</option>
                <option value="triage">View + settle/snooze/wake</option>
              </select>
              <label class="small"><input type="checkbox" bind:checked={desktopView} /> See the desktop</label>
              <label class="small"><input type="checkbox" bind:checked={desktopStop} disabled={scope !== 'triage'} /> Stop the desktop</label>
              <div class="row"><button class="btn primary" disabled={devBusy} onclick={approve}>Approve device</button></div>
            </div>
          {/if}
          {#each devices as device (device.id)}
            <div class="card">
              <div class="row">
                <span class="small">{device.label} · {device.scope}</span>
                <span class="spacer"></span>
                <button class="btn danger" disabled={devBusy} onclick={() => (revoking = device)}>Revoke</button>
              </div>
              <label class="small"><input type="checkbox" bind:checked={device.desktopView} /> See the desktop</label>
              <label class="small"><input type="checkbox" bind:checked={device.desktopStop} disabled={device.scope !== 'triage'} /> Stop the desktop</label>
              {#if device.displays !== undefined}
                <label class="small"><input type="checkbox" bind:checked={device.displays} disabled={device.scope !== 'triage'} /> Use TVs</label>
              {/if}
              <button class="btn" disabled={devBusy} onclick={() => saveDesktop(device)}>Save access</button>
            </div>
          {/each}
          {#if revoking}
            <div class="card" role="alertdialog">
              <div>Revoke {revoking.label}?</div>
              <div class="row">
                <button class="btn danger" onclick={() => revoking && revoke(revoking)}>Revoke access</button>
                <button class="btn" onclick={() => (revoking = null)}>Cancel</button>
              </div>
            </div>
          {/if}
          {#if devMsg}<div class:error={devErr} role="status">{devMsg}</div>{/if}
        </section>
      {/if}
    </div>
  </div>
</div>

<script lang="ts">
  import { onMount, onDestroy } from 'svelte'
  import { providerConnection } from '../lib/provider-connection'
  import { selfHostGuide } from '../lib/self-host-guide'
  import { api as commands, errorMessage, type SetupStatus, type HostedAgent, type HostedProvider, type SignInCheck } from '../lib/api'
  import { hive } from '../lib/store.svelte'
  import { bindConnection } from '../lib/connection'
  import { deviceLabel } from '../lib/pairing'
  import { phone } from '../lib/phone'
  import { web } from '../lib/platform'
  const openedConnection = hive.connectionEpoch
  const api = bindConnection(commands, () => !hive.switching && openedConnection === hive.connectionEpoch)
  let recoveryInput = $state('')
  let status = $state<SetupStatus | null>(null)
  let agents = $state<HostedAgent[]>([])
  let providers = $state<HostedProvider[]>([])
  let busy = $state(false), message = $state(''), recovery = $state(''), code = $state(''), backedUp = $state(false)
  let name = $state(''), instructions = $state(''), model = $state(''), providerId = $state(''), consent = $state(false)
  let connectionID = $state(''), endpoint = $state(''), apiKey = $state(''), project = $state('')
  let connectionMessage = $state(''), connectionFailed = $state(false)
  let stopping = $state<HostedAgent | null>(null)
  interface Creation { requestId: string; name: string; instructions: string; providerId: string; model: string }
  let pending = $state<Creation | null>(null)
  const supported = $derived(status?.capabilities.hosted.available && status?.capabilities.hosted.capabilities?.includes('agent-create-request-id-v1'))
  const chosen = $derived(providers.find(p => p.id === providerId))
  // Subscriptions: the vendor's own coding app, signed in on the server with `sudo ./hive login <cli>`.
  const planNames: Record<string, string> = { claude: 'Claude', chatgpt: 'ChatGPT', antigravity: 'Google Antigravity', grok: 'Grok' }
  const planName = (cli: string) => planNames[cli] ?? cli
  const subscriptionKinds = $derived(status?.capabilities.hosted.capabilities?.includes('subscription-providers-v1')
    ? (status?.capabilities.hosted.providerKinds ?? []).filter(k => k.endsWith('-subscription')) : [])
  const cliOf = (kind: string) => kind.replace(/-subscription$/, '')
  const signInText = (p: HostedProvider) => !p.signIn ? 'Sign-in not checked yet.'
    : p.signIn.signedIn ? `Signed in. Checked ${new Date(p.signIn.checkedAt).toLocaleString()}.` : (p.signIn.error ?? 'Not signed in.')
  const draftKey = () => {
    if (!status) throw new Error('Check this server before loading a creation request.')
    return `hive.hosted.create|${hive.server}|${status.installPubkey}|${status.owner}`
  }
  let discarding = $state(false)
  function discard() {
    localStorage.removeItem(draftKey()); pending = null; discarding = false
    message = 'Saved retry discarded. Check the agent list before starting another creation; an agent may already exist.'
  }
  async function run(work: () => Promise<void>, onError?: (message: string) => void) {
    if (busy) return
    busy = true; message = ''
    try { await work() } catch (e) { message = errorMessage(e); onError?.(message) }
    finally { busy = false }
  }
  async function check() {
    status = await api.setupStatus()
    hive.applySetupStatus(hive.server, status)
    const saved = localStorage.getItem(draftKey())
    pending = saved ? JSON.parse(saved) : null
  }
  async function load() {
    await check()
    if (!supported) return
    agents = (await api.hosted<{agents: HostedAgent[]}>('GET', 'agents')).agents
    providers = (await api.hosted<{providers: HostedProvider[]}>('GET', 'providers')).providers
  }
  async function generate() {
    hive.signing = await api.setupGenerate()
    recovery = await api.setupRecovery()
  }
  async function claim() {
    recovery = ''
    await api.setupClaim(code, deviceLabel())
    phone()?.paired()
    code = ''; hive.completeOwnerSetup(); await check(); await hive.refresh()
    message = 'Server claimed and this device connected. Add a provider connection, then create an agent.'
  }
  async function connect() {
    await api.setupPairOwner(deviceLabel())
    phone()?.paired()
    hive.completeOwnerSetup()
    await hive.refresh()
    message = 'This owner device is connected.'
  }
  async function create() {
    if (!pending) {
      if (!consent || !chosen || !name.trim() || !model.trim()) throw new Error('Check the agent details and provider consent.')
      const draft = { requestId: crypto.randomUUID(), name: name.trim(), instructions, providerId, model: model.trim() }
      // Only offer Resume once the request ID will survive a reload.
      try {
        localStorage.setItem(draftKey(), JSON.stringify(draft))
      } catch {
        throw new Error('No request was sent. Allow local storage or free up space, then try again.')
      }
      pending = draft
    }
    const agent = await api.hosted<HostedAgent>('POST', 'agents', pending)
    await api.authorizeAgent(agent.id)
    localStorage.removeItem(draftKey()); pending = null
    name = ''; instructions = ''; model = ''; consent = false
    await load()
    message = 'Agent created. Choose a project and add it below, then send it a message to check the reply.'
  }
  async function lifecycle(agent: HostedAgent, action: 'start' | 'stop') {
    stopping = null
    await api.hosted('POST', `agents/${agent.id}/${action}`, {})
    await load()
  }
  async function authorize(agent: HostedAgent) { await api.authorizeAgent(agent.id); await load() }
  async function add(agent: HostedAgent) {
    await api.hostedAddToProject(agent.id, project); await hive.refresh()
    message = 'Agent added as a bot. Open the project and select it when sending a message.'
  }
  async function saveProvider() {
    if (busy) return
    let draft: { id: string; endpoint: string }
    try { draft = providerConnection(connectionID, endpoint, !!apiKey, providers.map(p => p.id)) }
    catch (e) { connectionFailed = true; connectionMessage = errorMessage(e); return }
    const secret = apiKey; apiKey = ''
    connectionFailed = false; connectionMessage = 'Adding connection…'
    await run(async () => {
      if (!status?.capabilities.hosted.capabilities?.includes('provider-create-only-v1')) throw new Error('Update the server before adding provider connections safely.')
      await api.hosted('PUT', `providers/${draft.id}`, {kind:'openai-compatible', baseUrl:draft.endpoint, createOnly:true, ...(secret ? {apiKey:secret} : {})})
      connectionID = ''; endpoint = ''; providerId = draft.id; consent = false
      try { await load() } catch { throw new Error('The connection was added, but refreshing failed. Use Load agents and connections to continue.') }
      connectionMessage = `Connection ${draft.id} added.`
    }, error => { connectionFailed = true; connectionMessage = error })
  }

  async function addSubscription(kind: string) {
    const cli = cliOf(kind)
    await api.hosted('PUT', `providers/${cli}`, { kind, createOnly: true })
    await load()
    providerId = cli; consent = false
    message = `Added ${planName(cli)} (my subscription). Now sign in on your server: sudo ./hive login ${cli}. Then choose Check sign-in.`
  }
  async function checkSignIn(p: HostedProvider) {
    const result = await api.hosted<SignInCheck>('POST', `providers/${p.id}/check`, {})
    await load()
    message = result.signedIn ? `${planName(p.subscription ?? p.id)} is signed in.` : (result.error ?? 'Not signed in.')
  }

  onMount(() => { void run(check) })
  onDestroy(() => { recovery = ''; recoveryInput = ''; apiKey = ''; code = '' })
</script>

<svelte:window onblur={() => { recovery = ''; recoveryInput = ''; apiKey = '' }} />
<section id="server-setup">
  <h2>Your server and agents</h2>
  {#if !web}<p class="small muted">Hive connects to a server you operate. Install the Hive server package first, then save its HTTPS address above.</p>{/if}
  <details><summary>Server setup guide</summary><pre style="white-space:pre-wrap;font:inherit;line-height:1.6">{selfHostGuide}</pre></details>
  <button class="btn" disabled={busy} onclick={() => run(check)}>Check server setup</button>
  {#if busy}<p role="status">Working…</p>{/if}
  {#if message}<p role="status">{message}</p>{/if}
  {#if status}
    <p class="small">Server {status.release ?? status.version.version} · {status.claimed ? 'Already claimed' : 'Ready for its first owner'}</p>
    <p class="small muted">Installation: {status.installPubkey}</p>
    {#if status.ownerSource === 'config'}
      <p class="small muted">Private deployment: ownership is managed in the server configuration. {web ? 'Sign in and pair devices on this page.' : 'Use This device and Signing identity.'}</p>
    {:else if !status.claimed && web}
      <p class="small muted">Claim this server from a Hive app on a computer or phone. The browser never holds your key, so it can't create one.</p>
    {:else if !status.claimed}
      <button class="btn" disabled={busy} onclick={() => run(generate)}>{hive.signing.saved ? 'Show recovery key' : 'Create my signing identity'}</button>
      {#if recovery}
        <p class="small">Save this recovery key separately in your password manager. Anyone with it controls this server. It does not sync between devices.</p>
        <input type="text" aria-label="Recovery key" readonly value={recovery} autocomplete="off" spellcheck="false" />
        <button class="btn" onclick={() => recovery = ''}>Hide recovery key</button>
      {/if}
      <input type="password" bind:value={recoveryInput} aria-label="Existing recovery key" placeholder="Or import your existing recovery key" autocomplete="off" />
      <button class="btn" disabled={busy || !recoveryInput} onclick={() => run(async () => { const nsec = recoveryInput; recoveryInput = ''; hive.signing = await api.setupImport(nsec) })}>Use my recovery key</button>
      {#if hive.signing.saved}
        <label><input type="checkbox" bind:checked={backedUp} /> I saved my recovery key separately</label>
        <input type="password" aria-label="First-owner claim code" bind:value={code} placeholder="Claim code from your server" autocomplete="off" />
        <button class="btn primary" disabled={busy || !backedUp || !code.trim()} onclick={() => run(claim)}>Claim my server</button>
      {/if}
    {:else}
      {#if web}
        {#if !hive.signing.saved}<p class="small muted">Sign in below to manage agents.</p>{/if}
      {:else}
      <p class="small muted">{hive.signing.saved ? "The owner's signing identity is saved on this device." : "Import the owner's recovery key in Signing identity, then connect this device. Pairing alone does not make another device an owner."}</p>
      <button class="btn" disabled={busy || !hive.signing.saved} onclick={() => run(connect)}>Connect this owner device</button>
      {/if}
      <button class="btn" disabled={busy || !hive.signing.saved} onclick={() => run(load)}>Load agents and connections</button>
      {#if supported}
        <p class="small muted">Agents run on your server. Provider requests can incur charges. A running process does not confirm a reply.</p>
        <label class="field">Project for agent access
          <select bind:value={project}><option value="">Choose a project</option>{#each hive.channels.filter(c => c.channelType !== 'dm') as channel}<option value={channel.channelId}>{channel.channelName}</option>{/each}</select>
        </label>
        <button class="btn" onclick={() => hive.modal = {kind:'newProject', hostedAgents: agents.map(a => ({ pubkey: a.pubkey, name: a.name }))}}>New project…</button>
        {#each agents as agent (agent.id)}
          <div class="card">
            <strong>{agent.name}</strong>
            <div class="small">Process: {agent.state} · {agent.providerId} / {agent.model}</div>
            {#if agent.lastError}<div class="error">{agent.lastError}</div>{/if}
            <div class="row">
              <button class="btn" disabled={busy || !project} onclick={() => run(() => add(agent))}>Add to chosen project</button>
              {#if agent.state === 'awaiting_authorization'}<button class="btn" disabled={busy} onclick={() => run(() => authorize(agent))}>Authorize and start</button>
              {:else}<button class="btn" disabled={busy || agent.state === 'running'} onclick={() => run(() => lifecycle(agent,'start'))}>Start</button><button class="btn danger" disabled={busy || agent.state === 'stopped'} onclick={() => stopping = agent}>Stop…</button>{/if}
            </div>
          </div>
        {/each}
        {#if stopping}
          <div class="card" role="alertdialog" aria-label="Stop agent">
            <p>Stop {stopping.name}? This interrupts active work in every project. It stays stopped after a server restart.</p>
            <button class="btn danger" onclick={() => stopping && run(() => lifecycle(stopping!,'stop'))}>Stop agent</button><button class="btn" onclick={() => stopping = null}>Cancel</button>
          </div>
        {/if}
        <h3>New agent</h3>
        {#if pending}
          <p class="small">Creation is unfinished. Resume the saved request so a lost reply cannot create a duplicate.</p>
          <button class="btn primary" disabled={busy} onclick={() => run(create)}>Resume creation</button>
          <button class="btn" disabled={busy} onclick={() => discarding = true}>Discard saved retry…</button>
          {#if discarding}
            <div role="alertdialog" class="card">
              <p>Discard this retry? This does not delete an agent. A lost receipt may mean it already exists; check the list before creating another.</p>
              <button class="btn danger" onclick={discard}>Discard saved retry</button><button class="btn" onclick={() => discarding = false}>Cancel</button>
            </div>
          {/if}
        {:else}
          <input type="text" bind:value={name} aria-label="Agent name" placeholder="Agent name" maxlength="60" />
          <textarea bind:value={instructions} aria-label="Day-to-day instructions" placeholder="Day-to-day instructions" rows="4"></textarea>
          <select aria-label="Provider connection" bind:value={providerId} onchange={() => consent = false}><option value="">Choose a connection</option>{#each providers as provider}<option value={provider.id}>{provider.id}</option>{/each}</select>
          <input type="text" bind:value={model} aria-label="Model ID" placeholder={chosen?.subscription ? 'Model (Check sign-in lists them)' : 'Model ID from this provider'} list="hosted-models" />
          <datalist id="hosted-models">{#each chosen?.signIn?.models ?? [] as option}<option value={option}></option>{/each}</datalist>
          {#if chosen?.subscription}
            <p class="small">Messages, instructions and attachments from projects you add this agent to will be processed by {planName(chosen.subscription)} on your own plan, through your server. It answers only you.</p>
            <label><input type="checkbox" bind:checked={consent} /> I allow {planName(chosen.subscription)} to process that content</label>
          {:else if chosen}
            <p class="small">Messages, instructions and attachments from projects you add this agent to will be processed through your server by {chosen.baseUrl ?? chosen.kind}.</p>
            <label><input type="checkbox" bind:checked={consent} /> I allow this provider to process that content</label>
          {/if}
          <button class="btn primary" disabled={busy || !name.trim() || !model.trim() || !chosen || !consent} onclick={() => run(create)}>Create agent</button>
        {/if}
        {#if subscriptionKinds.length}
          <h3>Use your own subscription</h3>
          <p class="small muted">Agents can run on your own plan instead of an API key. You sign in once, in your server's terminal; the sign-in stays on your server and Hive never sees it. These agents answer only you.</p>
          {#each subscriptionKinds as kind (kind)}
            {@const cli = cliOf(kind)}
            {@const connection = providers.find(p => p.kind === kind)}
            <div class="card">
              <strong>{planName(cli)} (my subscription)</strong>
              {#if connection}
                <div class="small" role="status">{signInText(connection)}</div>
                <p class="small muted">To sign in, run this on your server: <code>sudo ./hive login {cli}</code></p>
                <button class="btn" disabled={busy} onclick={() => run(() => checkSignIn(connection))}>Check sign-in</button>
              {:else}
                <button class="btn" disabled={busy} onclick={() => run(() => addSubscription(kind))}>Add {planName(cli)}</button>
              {/if}
            </div>
          {/each}
        {/if}
        <h3>Add an OpenAI-compatible connection</h3>
        <p class="small muted">Enter your own endpoint and model ID. Compatibility must be checked with that provider. The key is sent only to this server, never published to the relay.</p>
        <input type="text" bind:value={connectionID} aria-label="Connection ID" placeholder="New connection ID" disabled={busy} />
        <p class="small muted">Use 1–40 lowercase letters or digits. Hyphens are optional; spaces are not allowed.</p>
        <input type="text" bind:value={endpoint} aria-label="Provider API base URL" placeholder="Provider API base URL" disabled={busy} />
        <input type="password" bind:value={apiKey} aria-label="Provider API key" placeholder="Provider API key (if required)" autocomplete="off" disabled={busy} />
        <button class="btn" disabled={busy} onclick={saveProvider}>Add connection</button>
        {#if connectionMessage}<p role="status" class:error={connectionFailed} data-testid="provider-feedback">{connectionMessage}</p>{/if}
        <p class="small muted">Editing an agent or replacing a provider connection is unavailable in this server version. Stop an agent to pause it without losing its identity or memberships.</p>
      {:else}<p class="small muted">Update this server to use hosted agent management safely.</p>{/if}
    {/if}
  {/if}
</section>

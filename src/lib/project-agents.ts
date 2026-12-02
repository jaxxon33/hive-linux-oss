import type { Agent } from './types'

/** `/api/agents` only lists the server's own agent files, so agents an owner
 *  creates in Hive (hosted agents) are added for New Project. Directory entries
 *  win on duplicates; invalid keys are dropped. Matches hive-apple
 *  `AgentDirectory.merged`. */
export function withHostedAgents(directory: Agent[], hosted: { pubkey: string; name: string }[] = []): Agent[] {
  const seen = new Set(directory.map((a) => a.pubkey.toLowerCase()))
  const extra: Agent[] = []
  for (const h of hosted) {
    const pubkey = h.pubkey.toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(pubkey) || seen.has(pubkey)) continue
    seen.add(pubkey)
    extra.push({ pubkey, title: h.name, name: h.name })
  }
  return [...directory, ...extra]
}

/** Buzz speech-bubble palette: FNV-1a identity hash, 16 hue slots, Codex cyan. */
export function agentHue(pubkey: string): number {
  const identity = pubkey.trim().toLowerCase()
  if (identity === '93dd44887a9417891f4cf33b9c8ee2537777953e0c9212edef8063bf0a86cd35') return 180
  let hash = 2166136261
  for (const character of identity) {
    hash ^= character.charCodeAt(0)
    hash = Math.imul(hash, 16777619)
  }
  return Math.round(((hash >>> 0) % 16) * 360 / 16)
}

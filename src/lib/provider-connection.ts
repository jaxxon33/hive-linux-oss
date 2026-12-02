/** Validate before owner authentication; never include the key in errors. */
export function providerConnection(id: string, endpoint: string, hasAPIKey: boolean, existingIDs: string[]) {
  id = id.trim(); endpoint = endpoint.trim()
  if (!/^[a-z0-9-]{1,40}$/.test(id)) throw new Error('Use 1–40 lowercase letters or digits, with optional hyphens. Spaces are not allowed.')
  if (existingIDs.includes(id)) throw new Error('A connection with this ID already exists. Choose a different ID.')
  let url: URL
  try { url = new URL(endpoint) } catch { throw new Error('Enter an http:// or https:// API base URL without sign-in details, a query or a fragment.') }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password || /^https?:\/\/[^/?#]*@/i.test(endpoint) || url.search || url.hash || endpoint.includes('?') || endpoint.includes('#')) throw new Error('Enter an http:// or https:// API base URL without sign-in details, a query or a fragment.')
  if (hasAPIKey && url.protocol !== 'https:') throw new Error('A connection with an API key requires an https:// API base URL.')
  return { id, endpoint }
}

// Signing in the browser build. The owner's key stays in their Nostr signing
// extension (NIP-07); this page asks it to sign one event at a time and never
// sees the key.
import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils'
import { failure } from './http'

export interface SignedEvent {
  id: string
  pubkey: string
  created_at: number
  kind: number
  tags: string[][]
  content: string
  sig: string
}

interface Extension {
  signEvent(event: Pick<SignedEvent, 'created_at' | 'kind' | 'tags' | 'content'>): Promise<SignedEvent>
  /** Not in NIP-07; some extensions offer it. */
  signSchnorr?(hash: string): Promise<string>
}

export const hex64 = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
export const now = () => Math.floor(Date.now() / 1000)
export const sha256Hex = (data: Uint8Array | string) => bytesToHex(sha256(typeof data === 'string' ? utf8ToBytes(data) : data))

export function extension(): Extension {
  const nostr = (globalThis as { nostr?: Extension }).nostr
  if (!nostr?.signEvent) {
    throw failure('missing_key',
      'This browser has no Nostr signing extension. Use Alby or nos2x on a computer, or Nostash in Safari on iPhone.')
  }
  return nostr
}

export function eventId(event: Omit<SignedEvent, 'id' | 'sig'>): string {
  return sha256Hex(JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content]))
}

/** Ask the extension for one signature and check it signed exactly this, as
 *  the owner. The server or relay verifies the signature itself. */
export async function sign(owner: string, kind: number, tags: string[][], content: string, at = now()): Promise<SignedEvent> {
  const draft = { kind, created_at: at, tags, content }
  let signed: SignedEvent
  try {
    signed = await extension().signEvent(structuredClone(draft))
  } catch (error) {
    if (error && typeof error === 'object' && 'kind' in error && error.kind === 'missing_key') throw error
    throw failure('refused', 'The signing extension did not sign this. Your draft is saved.')
  }
  if (signed?.pubkey !== owner.toLowerCase()) {
    throw failure('wrong_identity', 'The signing extension uses a different identity. Switch it to the owner.')
  }
  const same = signed.kind === kind && signed.created_at === at && signed.content === content &&
    JSON.stringify(signed.tags) === JSON.stringify(tags)
  if (!same || signed.id !== eventId(signed) || typeof signed.sig !== 'string' || !/^[0-9a-f]{128}$/.test(signed.sig)) {
    throw failure('invalid_event', 'The signed event could not be verified.')
  }
  // Extensions may add fields of their own; keep only the event.
  const { id, pubkey, created_at, sig } = signed
  return { id, pubkey, created_at, kind, tags, content, sig }
}

/** Base64 of an event, for an `Authorization: Nostr …` header. */
export function encode(event: SignedEvent, urlSafe = false): string {
  let binary = ''
  for (const byte of utf8ToBytes(JSON.stringify(event))) binary += String.fromCharCode(byte)
  const text = btoa(binary)
  return urlSafe ? text.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : text
}

/** `Authorization` for one request to `url` (NIP-98), for these exact body bytes. */
export async function nip98(owner: string, url: string, method: string, body: string): Promise<string> {
  const event = await sign(owner, 27235,
    [['u', url], ['method', method], ['challenge', crypto.randomUUID()], ['payload', sha256Hex(body)]], '')
  return `Nostr ${encode(event)}`
}

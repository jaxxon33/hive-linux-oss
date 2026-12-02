// Generates tests/vectors/event-ids.json with nostr-tools as the reference
// implementation. The Rust tests assert that our event ids match these.
// Key: public test scalar 3 (never a real identity).
import { finalizeEvent, getPublicKey, nip19 } from 'nostr-tools'
import { writeFileSync } from 'node:fs'

const sk = new Uint8Array(32); sk[31] = 3
const contents = {
  plain: 'hello hive',
  control: 'a\u0000b\u0001c\u0008d\te\nf\u000bg\u000ch\ri\u001fj\u007fk',
  line_separators: 'x y z',
  emoji: 'bees \u{1F41D} and \u{1F468}‍\u{1F469}‍\u{1F467} done ✅',
  quotes: 'say "hi" \\ back/slash </script>',
  empty: '',
}
const tags = [['h', 'c0ffee00-0000-4000-8000-000000000001'], ['p', 'ab'.repeat(32)], ['e', 'cd'.repeat(32), '', 'reply']]
const out = { nsec: nip19.nsecEncode(sk), pubkey: getPublicKey(sk), created_at: 1790000000, tags, events: {} }
for (const [name, content] of Object.entries(contents)) {
  const ev = finalizeEvent({ kind: 9, created_at: out.created_at, tags, content }, sk)
  out.events[name] = { content, id: ev.id }
}
writeFileSync(new URL('./event-ids.json', import.meta.url), JSON.stringify(out, null, 2) + '\n')
console.log(out.pubkey, out.nsec)

import { describe, it, expect } from 'vitest'
import { bindConnection } from './connection'
describe('connection-bound callbacks', () => {
  it('refuses a delayed save before it can reach the next server', async () => {
    let epoch = 0, saves = 0
    const api = bindConnection({ save: async () => { saves++; return 'saved' } }, () => epoch === 0)
    await api.save()
    epoch++
    await expect(api.save()).rejects.toThrow('server changed')
    expect(saves).toBe(1)
  })
  it('discards a late response and prevents the next step after A → B → A', async () => {
    let epoch = 0, writes = 0
    let finish!: (value: string) => void
    const api = bindConnection({ read: () => new Promise<string>(resolve => finish = resolve), write: async () => { writes++ } }, () => epoch === 0)
    const pending = (async () => { await api.read(); await api.write() })()
    epoch += 2; finish('old-server data')
    await expect(pending).rejects.toThrow('server changed')
    expect(writes).toBe(0)
  })
})

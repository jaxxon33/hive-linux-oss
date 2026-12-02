import { describe, expect, it } from 'vitest'
import { isWorking, type WorkingActivity } from './working'
const now = Date.parse('2026-10-06T12:00:00Z')
const activity: WorkingActivity = { generatedAt: new Date(now).toISOString(), entries: [
  { channelId:'project', rootId:'thread-a', pubkey:'alpha', expiresAt:new Date(now + 1000).toISOString() },
  { channelId:'project', rootId:'thread-b', pubkey:'beta', expiresAt:new Date(now + 1000).toISOString() },
] }
describe('working activity', () => {
  it('lights the project and only the matching thread/agent', () => {
    expect(isWorking(activity, now, {channelId:'project'})).toBe(true)
    expect(isWorking(activity, now, {rootId:'thread-a', pubkey:'ALPHA'})).toBe(true)
    expect(isWorking(activity, now, {rootId:'thread-a', pubkey:'beta'})).toBe(false)
    expect(isWorking(activity, now, {rootId:'thread-c'})).toBe(false)
  })
  it('stops after removal, expiry, or a stale/unavailable snapshot', () => {
    expect(isWorking({...activity,entries:[]}, now, {channelId:'project'})).toBe(false)
    expect(isWorking(activity, now+1000, {channelId:'project'})).toBe(false)
    expect(isWorking({...activity,generatedAt:new Date(now-35000).toISOString()}, now, {})).toBe(false)
    expect(isWorking({...activity,generatedAt:'bad'}, now, {})).toBe(false)
    expect(isWorking(null, now, {})).toBe(false)
  })
})

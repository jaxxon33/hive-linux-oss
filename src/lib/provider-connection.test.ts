import { describe, it, expect } from 'vitest'
import { providerConnection } from './provider-connection'

describe('provider connection entry', () => {
  it('accepts IDs with no hyphen and trims pasted boundaries', () => {
    expect(providerConnection(' phonetest ', ' https://provider.example/v1 ', false, [])).toEqual({id:'phonetest',endpoint:'https://provider.example/v1'})
    expect(providerConnection('phone-test', 'http://provider.example/v1', false, []).id).toBe('phone-test')
  })
  it('explains invalid names and existing IDs', () => {
    for (const id of ['', 'phone test', 'PhoneTest', 'phone_test', 'a'.repeat(41)]) expect(() => providerConnection(id, 'https://provider.example/v1', false, [])).toThrow('optional hyphens')
    expect(() => providerConnection('phonetest', 'https://provider.example/v1', false, ['phonetest'])).toThrow('already exists')
  })
  it('refuses malformed and credential-bearing addresses', () => {
    for (const endpoint of ['invalid', 'ftp://provider.example', 'https://user:password@provider.example/v1', 'https://@provider.example/v1', 'https://provider.example/v1?key=secret', 'https://provider.example/v1#']) expect(() => providerConnection('phonetest', endpoint, false, [])).toThrow('API base URL')
    expect(() => providerConnection('phonetest', 'http://provider.example/v1', true, [])).toThrow('requires an https://')
  })
})

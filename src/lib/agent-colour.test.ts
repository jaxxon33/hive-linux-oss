import { describe, expect, it } from 'vitest'
import { agentHue } from './agent-colour'
describe('Buzz identity colour parity', () => {
  it('matches historical hue 180 for 93dd4488', () => {
    expect(agentHue('93dd44887a9417891f4cf33b9c8ee2537777953e0c9212edef8063bf0a86cd35')).toBe(180)
    expect(agentHue(' 93DD44887A9417891F4CF33B9C8EE2537777953E0C9212EDEF8063BF0A86CD35 ')).toBe(180)
  })
  it('matches historical hue 180 for 280b5396', () => {
    expect(agentHue('280b53965ecf0f0b7a1cf821a58cef4a4da6c54f1acc37d1ba4abf760b4dea33')).toBe(180)
    expect(agentHue(' 280B53965ECF0F0B7A1CF821A58CEF4A4DA6C54F1ACC37D1BA4ABF760B4DEA33 ')).toBe(180)
  })
  it('matches historical hue 135 for b41ea9dc', () => {
    expect(agentHue('b41ea9dccb4b6ad92951955cd373138a16184a3cba9184850053f581640e9ffc')).toBe(135)
    expect(agentHue(' B41EA9DCCB4B6AD92951955CD373138A16184A3CBA9184850053F581640E9FFC ')).toBe(135)
  })
  it('matches historical hue 270 for e5755e77', () => {
    expect(agentHue('e5755e77ca3c8ad0826b78090fc59709073b3d2d9358ff0f6d2c9b5f344d036f')).toBe(270)
    expect(agentHue(' E5755E77CA3C8AD0826B78090FC59709073B3D2D9358FF0F6D2C9B5F344D036F ')).toBe(270)
  })
})

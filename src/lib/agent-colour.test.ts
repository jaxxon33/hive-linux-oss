import { describe, expect, it } from 'vitest'
import { agentHue } from './agent-colour'
describe('Buzz identity colour parity', () => {
  it('matches historical hue 180 for 93dd4488', () => {
    expect(agentHue('93dd44887a9417891f4cf33b9c8ee2537777953e0c9212edef8063bf0a86cd35')).toBe(180)
    expect(agentHue(' 93DD44887A9417891F4CF33B9C8EE2537777953E0C9212EDEF8063BF0A86CD35 ')).toBe(180)
  })
  it('matches historical hue 180 for 0d3bf162', () => {
    expect(agentHue('0d3bf16295d06910bf3f5fb85967f532f3ab3cc2d0b698d5c7e41ba4ea5ee874')).toBe(180)
    expect(agentHue(' 0D3BF16295D06910BF3F5FB85967F532F3AB3CC2D0B698D5C7E41BA4EA5EE874 ')).toBe(180)
  })
  it('matches historical hue 135 for 78c8d5f0', () => {
    expect(agentHue('78c8d5f08b79affd2b49c12a4b0062983475eb46c5296f62e338d74ff1fe4f7f')).toBe(135)
    expect(agentHue(' 78C8D5F08B79AFFD2B49C12A4B0062983475EB46C5296F62E338D74FF1FE4F7F ')).toBe(135)
  })
  it('matches historical hue 270 for 505aef9e', () => {
    expect(agentHue('505aef9ebdd25b001a3ff416d4a3baf69dad8199bfca8b6f3a6a9421cc1c9301')).toBe(270)
    expect(agentHue(' 505AEF9EBDD25B001A3FF416D4A3BAF69DAD8199BFCA8B6F3A6A9421CC1C9301 ')).toBe(270)
  })
})

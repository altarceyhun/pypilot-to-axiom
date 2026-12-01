import { describe, expect, it } from 'vitest'
import plugin, { ConfigSchema } from '../src/index.js'

// start() opens the CAN interface and connects to pypilot, so it is not
// called here: the tests must never touch a real bus or pilot.
describe('plugin', () => {
  it('is its own plugin, apart from signalk-raymarine-pilot-bridge and pypilot-to-st6002', () => {
    const p = plugin({})
    expect(p.id).toBe('pypilot-to-axiom')
    expect(p.name).toContain('Axiom')
    expect(p.schema()).toBe(ConfigSchema)
    expect(p.description).not.toMatch(/EV-1|NAC|V2/)
  })
})

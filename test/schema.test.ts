import { describe, expect, it } from 'vitest'
import { ConfigSchema } from '../src/index.js'
import { BEST_PRACTICE, FlatSchema, GROUPS, defaults, groupConfig, needsRegrouping, readConfig } from '../src/config.js'

type Prop = { type?: string; enum?: string[]; default?: unknown; anyOf?: unknown; title?: string; description?: string; properties?: Record<string, Prop>; required?: string[] }
const groups = ConfigSchema.properties as Record<string, Prop>
const flat = FlatSchema.properties as Record<string, Prop>

describe('config schema', () => {
  it('shows the best practice above the settings', () => {
    expect((ConfigSchema as Prop).description).toBe(BEST_PRACTICE)
    expect(BEST_PRACTICE).toContain('pypilot-to-st6002')
    expect(BEST_PRACTICE).toContain('205')
  })

  it('shows the settings in titled groups, each setting in one', () => {
    expect(Object.keys(groups)).toEqual(['pypilot', 'keys', 'alarms', 'nmea2000', 'extras'])
    for (const g of Object.values(groups)) {
      expect(g.type).toBe('object')
      expect(g.title).toBeTruthy()
    }
    const inGroups = Object.values(groups).flatMap((g) => Object.keys(g.properties!))
    expect(inGroups.sort()).toEqual(Object.keys(flat).sort())
    expect(Object.keys(defaults).sort()).toEqual(Object.keys(flat).sort())
    expect(Object.values(GROUPS).flat().sort()).toEqual(Object.keys(flat).sort())
  })

  it('has none of the settings that are gone', () => {
    for (const k of ['pilot', 'dryRun', 'autopilotDevice', 'serverUrl', 'modeMap', 'targetReference', 'rudderLimit', 'rudderSendFrom', 'seatalk1Heads', 'listenOnly']) {
      expect(flat[k]).toBeUndefined()
    }
  })

  it('speaks plainly: no EV-1, NAC-3 or V2 in the texts', () => {
    const text = JSON.stringify(ConfigSchema)
    expect(text).not.toMatch(/EV-1|NAC|V2/)
  })

  // The Admin UI draws a drop-down only for `enum`; anyOf/const is a text box.
  it('offers every fixed choice as an enum with its default among them', () => {
    const choices = Object.entries(flat).filter(([, p]) => p.enum || p.anyOf)
    expect(choices.map(([k]) => k).sort()).toEqual(['headingMode', 'hullType', 'routeLost', 'waypointAdvance', 'windMode'])
    for (const [, p] of choices) {
      expect(p.anyOf).toBeUndefined()
      expect(p.enum).toContain(p.default)
    }
  })

  it('pypilot on this computer, port 23322; rudder off', () => {
    expect(defaults).toMatchObject({ pypilotHost: 'localhost', pypilotPort: 23322, rudder: false, preferredAddress: 204 })
  })

  it('lets the optional texts stay empty', () => {
    for (const g of Object.values(groups)) for (const k of ['deviceName', 'rudderSource']) expect(g.required ?? []).not.toContain(k)
  })
})

describe('reading the saved configuration', () => {
  it('takes the groups the Admin UI saves', () => {
    const c = readConfig({ pypilot: { pypilotHost: '192.168.1.168' }, extras: { rudder: true } })
    expect(c).toMatchObject({ pypilotHost: '192.168.1.168', rudder: true, canInterface: 'can0' })
    expect(needsRegrouping({ pypilot: {}, extras: {} })).toBe(false)
    // the rudder group of before 6 Dec 2026 is read, and saved again in extras
    const before = { pypilot: {}, rudder: { rudder: true, rudderInstance: 2 } }
    expect(readConfig(before)).toMatchObject({ rudder: true, rudderInstance: 2 })
    expect(needsRegrouping(before)).toBe(true)
  })

  it('takes an older configuration, in other groups or flat, and drops what is gone', () => {
    const old = {
      general: { pilot: true, dryRun: false },
      modes: { headingMode: 'gps', modeMap: '' },
      nmea2000: { uniqueNumber: 42, seatalk1Heads: true },
      ev1: { attitude: false, rudderLimit: 25 },
      rudder: { rudder: true, rudderSendFrom: 'pilot' }
    }
    const c = readConfig(old) as Record<string, unknown>
    expect(c).toMatchObject({ headingMode: 'gps', uniqueNumber: 42, attitude: false, rudder: true })
    for (const k of ['dryRun', 'pilot', 'rudderLimit', 'seatalk1Heads', 'rudderSendFrom', 'modeMap']) expect(k in c).toBe(false)
    expect(needsRegrouping(old)).toBe(true)
    expect(readConfig({ rudder: true, uniqueNumber: 7 })).toMatchObject({ rudder: true, uniqueNumber: 7 })
  })

  it('groups a flat configuration as the Admin UI saves it', () => {
    const g = groupConfig({ ...defaults, uniqueNumber: 42 })
    expect(g.nmea2000.uniqueNumber).toBe(42)
    expect(Object.keys(g)).toEqual(Object.keys(GROUPS))
  })
})

import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { RudderSender, isN2kSource, rudderMessage } from '../src/rudder/index.js'

const DEG = Math.PI / 180

describe('PGN 127245 Rudder', () => {
  it('canboat reads back the position, + to starboard, and no orders', () => {
    const require = createRequire(import.meta.url)
    const { FromPgn } = require('@canboat/canboatjs')
    const m = rudderMessage(-13.45 * DEG, 0)
    const parsed = new FromPgn({}).parsePgnData({ pgn: 127245, src: 204, dst: 255, prio: 2 }, 8, Buffer.from(m.data), false)
    expect(parsed.fields.instance).toBe(0)
    expect(parsed.fields.position / DEG).toBeCloseTo(-13.45, 2)
    expect(parsed.fields.angleOrder).toBeUndefined()
    expect(m).toMatchObject({ pgn: 127245, dst: 255, prio: 2 })
  })

  it('is the same frame signalk-rudder-n2k sent, apart from the instance (recorded 27 Nov 2026)', () => {
    // from the server at 104: FF F8 FF 7F D1 F6 FF FF, −0.2351 rad, instance 255
    expect(rudderMessage(-0.2351, 255).data).toEqual([0xff, 0xf8, 0xff, 0x7f, 0xd1, 0xf6, 0xff, 0xff])
  })

  it('an angle out of range goes as not available', () => {
    expect(rudderMessage(10).data.slice(4, 6)).toEqual([0xff, 0x7f])
  })
})

describe('rudder sender', () => {
  const make = (opts: { source?: string; invert?: boolean } = {}) => {
    let now = 0
    const sent: number[] = []
    const s = new RudderSender({ send: (p) => sent.push(p), intervalMs: 100, now: () => now, ...opts })
    return { s, sent, at: (t: number) => (now = t) }
  }

  it('sends at most every interval', () => {
    const { s, sent, at } = make()
    at(0)
    s.update({ value: 0.1, source: 'pypilot' })
    at(50)
    s.update({ value: 0.2, source: 'pypilot' })
    at(100)
    s.update({ value: 0.3, source: 'pypilot' })
    expect(sent).toEqual([0.1, 0.3])
  })

  it('never sends a value that came from NMEA 2000: its own 127245 coming back', () => {
    const { s, sent } = make()
    expect(s.update({ value: 0.1, source: 'can0.204', fromN2k: true })).toBe(false)
    expect(sent).toEqual([])
    expect(s.counts()).toEqual({ sent: 0, skipped: 1 })
  })

  it('with a source set, only that one', () => {
    const { s, sent, at } = make({ source: 'pypilot' })
    s.update({ value: 0.1, source: 'other' })
    at(200)
    s.update({ value: 0.2, source: 'pypilot' })
    expect(sent).toEqual([0.2])
  })

  it('turns the sign round when told', () => {
    const { s, sent } = make({ invert: true })
    s.update({ value: 0.1, source: 'pypilot' })
    expect(sent).toEqual([-0.1])
  })

  it('ignores what is not a number', () => {
    const { s, sent } = make()
    s.update({ value: null, source: 'pypilot' })
    s.update({ value: NaN, source: 'pypilot' })
    expect(sent).toEqual([])
  })

  it('knows an NMEA 2000 source by its PGN or its address label', () => {
    expect(isN2kSource({ pgn: 127245 }, 'x')).toBe(true)
    expect(isN2kSource(undefined, 'can0.104')).toBe(true)
    expect(isN2kSource({ type: 'NMEA2000' }, 'n2k')).toBe(true)
    expect(isN2kSource({ type: 'plugin' }, 'pypilot')).toBe(false)
  })
})

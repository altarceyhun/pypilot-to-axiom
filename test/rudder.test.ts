import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { rudderMessage } from '../src/rudder/index.js'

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

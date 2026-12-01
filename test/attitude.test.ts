import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { attitudeMessage, readAttitude } from '../src/attitude/index.js'
import { Forwarder } from '../src/n2k/forward.js'
import { headingTrackControlMessage, SteeringMode } from '../src/n2k/raymarine.js'

const DEG = Math.PI / 180
const require = createRequire(import.meta.url)
const { FromPgn } = require('@canboat/canboatjs')
const parse = (pgn: number, data: number[]) =>
  new FromPgn({}).parsePgnData({ pgn, src: 204, dst: 255, prio: 2 }, data.length, Buffer.from(data), data.length > 8)

describe('PGN 127257 Attitude', () => {
  it('canboat reads back yaw, pitch and roll', () => {
    const m = attitudeMessage({ yaw: -0.2085, pitch: 0.0206, roll: -0.0055 })
    expect(m).toMatchObject({ pgn: 127257, dst: 255 })
    const f = parse(127257, m.data).fields
    expect(f.yaw).toBeCloseTo(-0.2085, 4)
    expect(f.pitch).toBeCloseTo(0.0206, 4)
    expect(f.roll).toBeCloseTo(-0.0055, 4)
  })

  it('is the frame the EV-1 sent for the same values (canboat recording)', () => {
    // 2024-02-17 …,127257,204,255,8,ff,db,f7,ce,00,c9,ff,ff
    expect(attitudeMessage({ yaw: -0.2085, pitch: 0.0206, roll: -0.0055 }).data).toEqual([0xff, 0xdb, 0xf7, 0xce, 0x00, 0xc9, 0xff, 0xff])
  })

  it('a missing angle goes as not available', () => {
    const f = parse(127257, attitudeMessage({ roll: 5 * DEG }).data).fields
    expect(f.yaw).toBeUndefined()
    expect(f.roll).toBeCloseTo(5 * DEG, 4)
  })

  it('reads the Signal K attitude object, nothing else', () => {
    expect(readAttitude({ roll: 0.1, pitch: 0.02, yaw: null })).toEqual({ roll: 0.1, pitch: 0.02, yaw: undefined })
    expect(readAttitude({ yaw: 1 })).toBeUndefined()
    expect(readAttitude(3)).toBeUndefined()
  })

  it('forwards at most every interval, never from NMEA 2000', () => {
    let now = 0
    const sent: unknown[] = []
    const f = new Forwarder({ send: (a) => sent.push(a), read: readAttitude, intervalMs: 200, now: () => now })
    f.update({ value: { roll: 0.1 }, source: 'pypilot' })
    now = 100
    f.update({ value: { roll: 0.2 }, source: 'pypilot' })
    now = 300
    f.update({ value: { roll: 0.3 }, source: 'can0.204', fromN2k: true })
    f.update({ value: { roll: 0.4 }, source: 'pypilot' })
    expect(sent).toEqual([
      { roll: 0.1, pitch: undefined, yaw: undefined },
      { roll: 0.4, pitch: undefined, yaw: undefined }
    ])
  })
})

describe('PGN 127237 Heading/Track Control', () => {
  it('canboat reads back mode, references, heading to steer, heading and rudder limit', () => {
    const m = headingTrackControlMessage({
      steeringMode: SteeringMode.headingControl,
      headingToSteer: 144 * DEG,
      vesselHeading: 141 * DEG,
      rudderLimit: 25 * DEG
    })
    expect(m).toMatchObject({ pgn: 127237, dst: 255 })
    expect(m.data).toHaveLength(21)
    const f = parse(127237, m.data).fields
    expect(f).toMatchObject({
      rudderLimitExceeded: 'No',
      offHeadingLimitExceeded: 'No',
      offTrackLimitExceeded: 'No',
      override: 'No',
      steeringMode: 'Heading Control',
      turnMode: 'Rudder limit controlled',
      headingReference: 'Magnetic',
      commandedRudderDirection: 'No Order'
    })
    expect(f.headingToSteerCourse / DEG).toBeCloseTo(144, 1)
    expect(f.vesselHeading / DEG).toBeCloseTo(141, 1)
    expect(f.rudderLimit / DEG).toBeCloseTo(25, 1)
    expect(f.commandedRudderAngle).toBeUndefined()
    expect(f.track).toBeUndefined()
  })

  it('standby: main steering, no heading to steer', () => {
    const f = parse(127237, headingTrackControlMessage({ steeringMode: SteeringMode.mainSteering, rudderLimit: 25 * DEG }).data).fields
    expect(f.steeringMode).toBe('Main Steering')
    expect(f.headingToSteerCourse).toBeUndefined()
  })
})

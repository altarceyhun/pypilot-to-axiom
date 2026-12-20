import { afterEach, describe, expect, it, vi } from 'vitest'
import { attitude, heading, rudder } from '../src/pilot/boat.js'
import { Repeater } from '../src/n2k/repeat.js'
import { navigation } from '../src/pilot/index.js'

const DEG = Math.PI / 180
const values = (v: Record<string, number>) => ({ fresh: (n: string) => v[n] })

describe("the boat's data from pypilot", () => {
  it('heading in radians; the rudder + to starboard, the other way round from pypilot', () => {
    const p = values({ 'imu.heading_lowpass': 70, 'rudder.angle': 3.7 })
    expect(heading(p)).toBeCloseTo(70 * DEG, 6)
    expect(rudder(p)).toBeCloseTo(-3.7 * DEG, 6)
  })

  it('the pilot side never takes heading or rudder from Signal K, which keeps old values', () => {
    const app = { getSelfPath: () => 1 }
    const gone = navigation(app, values({}))
    expect(gone.headingMagnetic()).toBeUndefined()
    expect(gone.headingTrue?.()).toBeUndefined()
    expect(gone.rudderAngle?.()).toBeUndefined()
    expect(navigation(app, values({ 'rudder.angle': -10 })).rudderAngle?.()).toBeCloseTo(10 * DEG, 6)
  })

  it('attitude as Signal K had it: yaw −π … π, nothing without pitch and roll', () => {
    const a = attitude(values({ 'imu.heading_lowpass': 350, 'imu.pitch': 2, 'imu.roll': -5 }))
    expect(a?.yaw).toBeCloseTo(-10 * DEG, 6)
    expect(a?.pitch).toBeCloseTo(2 * DEG, 6)
    expect(a?.roll).toBeCloseTo(-5 * DEG, 6)
    expect(attitude(values({ 'imu.heading_lowpass': 350 }))).toBeUndefined()
  })
})

describe('sending it', () => {
  afterEach(() => void vi.useRealTimers())

  it('every interval while there is a value, nothing without one', () => {
    vi.useFakeTimers()
    let v: number | undefined = 1
    const sent: number[] = []
    const r = new Repeater<number>({ intervalMs: 100, read: () => v, send: (x) => sent.push(x), error: () => {} })
    r.start()
    vi.advanceTimersByTime(300)
    expect(sent).toEqual([1, 1, 1])
    expect(r.active).toBe(true)
    v = undefined
    vi.advanceTimersByTime(300)
    expect(sent).toHaveLength(3)
    expect(r.active).toBe(false)
    v = 2
    vi.advanceTimersByTime(100)
    expect(sent).toEqual([1, 1, 1, 2])
    r.stop()
    vi.advanceTimersByTime(300)
    expect(sent).toHaveLength(4)
  })
})

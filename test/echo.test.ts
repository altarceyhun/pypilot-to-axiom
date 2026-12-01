import { describe, expect, it } from 'vitest'
import { guardEcho, isFromAddress, withoutEcho } from '../src/n2k/echo.js'

const n2k = (src: string, path = 'steering.autopilot.state') => ({
  source: { label: 'can0', type: 'NMEA2000', pgn: 65379, src },
  $source: `can0.${src}`,
  values: [{ path, value: 'standby' }]
})

describe('own messages coming back from NMEA 2000', () => {
  it('knows an update from our address, by source or $source', () => {
    expect(isFromAddress(n2k('204'), 204)).toBe(true)
    expect(isFromAddress(n2k('205'), 204)).toBe(false)
    expect(isFromAddress({ $source: 'can0.204' }, 204)).toBe(true)
    expect(isFromAddress({ source: { label: 'pypilot', type: 'plugin' }, $source: 'pypilot' }, 204)).toBe(false)
    expect(isFromAddress(n2k('204'), undefined)).toBe(false)
  })

  it('drops only those updates, and a delta with nothing else', () => {
    const other = { source: { label: 'pypilot' }, $source: 'pypilot', values: [{ path: 'steering.rudderAngle', value: 0.1 }] }
    const mixed = { context: 'vessels.self', updates: [n2k('204'), other] }
    expect(withoutEcho(mixed, 204)).toEqual({ context: 'vessels.self', updates: [other] })
    expect(withoutEcho({ updates: [n2k('204')] }, 204)).toBeUndefined()
    const untouched = { updates: [n2k('115')] }
    expect(withoutEcho(untouched, 204)).toBe(untouched)
  })

  it('is registered with the server and passes the rest on', () => {
    let handler: ((d: unknown, next: (d: unknown) => void) => void) | undefined
    const passed: unknown[] = []
    expect(guardEcho({ registerDeltaInputHandler: (h: typeof handler) => (handler = h) }, () => 205)).toBe(true)
    handler!({ updates: [n2k('205')] }, (d) => passed.push(d))
    handler!({ updates: [n2k('204')] }, (d) => passed.push(d))
    expect(passed).toEqual([{ updates: [n2k('204')] }])
    expect(guardEcho({}, () => 205)).toBe(false)
  })
})

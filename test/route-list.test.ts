// Stop Navigation on the Axiom: it sends an empty route list (129285) three
// times within two seconds. Signal K takes those for navigation data still
// coming, and keeps the destination until 15 s after them (19 Dec 2026).

import { describe, expect, it, vi } from 'vitest'
import { Bridge, type Navigation, type Pilot } from '../src/pilot/bridge.js'
import { navigation as withPypilot } from '../src/pilot/index.js'
import { FastPacketAssembler, fastPacketFrames, type N2kMessage } from '../src/n2k/n2k.js'
import { decodeRouteList } from '../src/n2k/route.js'

// heading and rudder, which come from pypilot, play no part here
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
const navigation = (app: any) => withPypilot(app, { fresh: () => undefined })

const flush = () => new Promise((r) => setTimeout(r, 0))
const text = (s: string): number[] => [s.length + 2, 1, ...Buffer.from(s, 'latin1')]
const i32 = (v: number): number[] => [...Buffer.from(Int32Array.of(v).buffer)]
const u16 = (v: number): number[] => [v & 0xff, v >> 8]
const wp = (id: number, name: string, p?: [number, number]): number[] => [...u16(id), ...text(name), ...i32(p ? Math.round(p[0] * 1e7) : 0x7fffffff), ...i32(p ? Math.round(p[1] * 1e7) : 0x7fffffff)]

// laid out as the Axiom sends them
const ROUTE = [...u16(2), ...u16(3), 0, 0, 0, 0, 0x07, ...text('Route'), 0xff, ...wp(2, 'ORIGIN', [10.1, -20.1]), ...wp(3, 'Waypoint 879', [10.2, -20.2]), ...wp(0xffff, 'N/A')]
const EMPTY = [...u16(0xffff), ...u16(3), 0, 0, 0, 0, 0x07, ...text('N/A'), 0xff, ...wp(0xffff, 'N/A'), ...wp(0xffff, 'N/A'), ...wp(0xffff, 'N/A')]
const msg = (data: number[], src = 0): N2kMessage => ({ pgn: 129285, src, dst: 255, prio: 7, data: Uint8Array.from(data) })

describe('the route list', () => {
  it('destination, empty, and nothing for what cannot be read', () => {
    expect(decodeRouteList(Uint8Array.from(ROUTE))).toEqual({ latitude: 10.2, longitude: -20.2 })
    expect(decodeRouteList(Uint8Array.from(EMPTY))).toBe('empty')
    expect(decodeRouteList(Uint8Array.from(ROUTE.slice(0, 40)))).toBeUndefined()
    expect(decodeRouteList(Uint8Array.from(EMPTY.slice(0, 20)))).toBeUndefined()
  })

  it('is put together from its frames', () => {
    const a = new FastPacketAssembler()
    const out = fastPacketFrames(ROUTE, 1).map((data) => a.push({ pgn: 129285, src: 0, dst: 255, prio: 7, data: Uint8Array.from(data) }))
    expect(Array.from(out.at(-1)!.data)).toEqual(ROUTE)
  })
})

describe('Stop Navigation', () => {
  function setup() {
    const stopped = vi.fn(async () => true)
    const pilot = { status: async () => undefined } as unknown as Pilot
    const nav = { hasDestination: () => true, plotterStopped: stopped } as unknown as Navigation
    const bridge = new Bridge({ send: () => {}, address: () => 204 }, pilot, nav, { targetReference: 'true', sendSeatalkModeDatagram: false, log: () => {}, error: () => {} })
    return { bridge, stopped }
  }

  it('once, with the destination the plotter had', async () => {
    const { bridge, stopped } = setup()
    bridge.handle(msg(ROUTE))
    for (let i = 0; i < 3; i++) bridge.handle(msg(EMPTY))
    await flush()
    expect(stopped.mock.calls).toEqual([[{ latitude: 10.2, longitude: -20.2 }]])
  })

  it('not from a plotter that had no route, nor for another one', async () => {
    const { bridge, stopped } = setup()
    bridge.handle(msg(EMPTY))
    bridge.handle(msg(ROUTE))
    bridge.handle(msg(EMPTY, 7))
    await flush()
    expect(stopped).not.toHaveBeenCalled()
  })

  it('clears only the destination that came from the plotter', async () => {
    const at = { latitude: 10.2, longitude: -20.2 }
    const course = (latitude: number, activeRoute: unknown = null) => ({ activeRoute, nextPoint: { position: { latitude, longitude: -20.2 } } })
    for (const [c, want] of [
      [course(10.2), true],
      [course(10.3), false],
      [course(10.2, { href: '/resources/routes/x' }), false],
      [{ activeRoute: null, nextPoint: null }, false]
    ] as const) {
      const clearDestination = vi.fn(async () => {})
      expect(await navigation({ getSelfPath: () => undefined, getCourse: async () => c, clearDestination }).plotterStopped!(at)).toBe(want)
      expect(clearDestination).toHaveBeenCalledTimes(want ? 1 : 0)
    }
    expect(await navigation({ getSelfPath: () => undefined }).plotterStopped!(at)).toBe(false)
  })
})

describe('the destination', () => {
  // 19 Dec 2026: cleared in the Course API, but the source priorities kept
  // the plotter's last position in the data model
  it('is the Course API\'s, not the one left in the data model', async () => {
    const at = { latitude: 10.2, longitude: -20.2 }
    let nextPoint: unknown = { position: at }
    const nav = navigation({ getSelfPath: (p: string) => (p.endsWith('nextPoint.position') ? { value: at } : undefined), getCourse: async () => ({ activeRoute: null, nextPoint }) })
    await nav.refresh!()
    expect(nav.hasDestination!()).toBe(true)
    const point = nav.nextPoint!()
    expect(point).toBeDefined()
    nextPoint = null
    await nav.refresh!()
    expect(nav.hasDestination!()).toBe(false)
    expect(nav.nextPoint!()).toBeUndefined()
  })

  it('from the data model on a server without getCourse', async () => {
    const nav = navigation({ getSelfPath: (p: string) => (p.endsWith('nextPoint.position') ? { value: { latitude: 1, longitude: 2 } } : undefined) })
    await nav.refresh!()
    expect(nav.hasDestination!()).toBe(true)
  })
})

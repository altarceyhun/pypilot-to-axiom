// Near the waypoint: pypilot steers for the bearing to the point, which
// swings round as the boat passes it (under way, 19 Dec 2026: 258° to 43° in
// two seconds at the end of a route).

import { describe, expect, it } from 'vitest'
import { Bridge, type BridgeOptions, type Navigation, type Pilot, type PilotStatus } from '../src/pilot/bridge.js'
import { navigation as withPypilot } from '../src/pilot/index.js'
import { AlarmId, PGN } from '../src/n2k/raymarine.js'
import type { N2kMessage, OutMessage } from '../src/n2k/n2k.js'

// heading and rudder, which come from pypilot, play no part here
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
const navigation = (app: any) => withPypilot(app, { fresh: () => undefined })

const flush = () => new Promise((r) => setTimeout(r, 0))
const st = (mode: string): PilotStatus =>
  mode === 'standby'
    ? { state: 'standby', engaged: false, target: null }
    : { state: ({ nav: 'route', gps: 'gps', compass: 'auto', wind: 'wind' } as Record<string, string>)[mode], engaged: true, target: 1, mode }

function setup(opts: Partial<BridgeOptions> = {}) {
  const box = { mode: 'nav', point: 'A' as string | undefined, distance: 500, behind: false, offered: true, duringRestart: () => {} }
  const calls: string[] = []
  const sent: OutMessage[] = []
  const pilot: Pilot = {
    status: async () => st(box.mode),
    setState: async (s) => {
      calls.push(`state ${s}`)
      box.mode = s === 'route' ? 'nav' : 'compass'
    },
    disengage: async () => {},
    adjust: async () => {},
    tack: async () => {},
    routeLost: async () => void calls.push('routeLost'),
    routeOffered: () => box.offered,
    holdCourse: async () => {
      calls.push('gps')
      box.mode = 'gps'
    }
  }
  const nav: Navigation = {
    headingTrue: () => 1,
    headingMagnetic: () => 1,
    variation: () => 0,
    windAngleApparent: () => undefined,
    hasDestination: () => box.point !== undefined,
    nextPoint: () => box.point,
    pointDistance: () => box.distance,
    pointBehind: () => box.behind,
    restartLeg: async () => {
      calls.push('restart leg')
      box.duringRestart()
    }
  }
  const bridge = new Bridge({ send: (m) => void sent.push(m), address: () => 204 }, pilot, nav, {
    targetReference: 'true',
    sendSeatalkModeDatagram: false,
    waypointAdvance: 'auto',
    log: () => {},
    error: () => {},
    ...opts
  })
  const start = Date.now() // the bridge also polls by itself after an action
  const poll = async (ms: number) => {
    await bridge.poll(start + ms)
    await flush()
  }
  const on = (id: number) => sent.some((m) => m.pgn === PGN.alarm && m.data[3] === 1 && m.data[4] === id)
  const alarm = () => on(AlarmId.pilotWaypointAdvance)
  // Pilot Route Complete
  const ended = () => on(35)
  return { bridge, box, calls, sent, poll, alarm, ended }
}
async function held(opts: Partial<BridgeOptions> = {}) {
  const t = setup(opts)
  await t.poll(0)
  t.box.distance = 49
  await t.poll(1000)
  expect(t.calls).toEqual(['gps'])
  t.calls.length = 0
  return t
}
const track: N2kMessage = {
  pgn: PGN.groupFunction, src: 0, dst: 204, prio: 3,
  data: Uint8Array.from('01 63 ff 00 f8 04 01 3b 07 03 04 04 81 01 05 ff ff'.split(' ').map((b) => parseInt(b, 16)))
}

describe('near the waypoint', () => {
  it('further off than 50 m, the route is followed', async () => {
    const t = setup()
    t.box.distance = 51
    await t.poll(0)
    await t.poll(1000)
    expect(t.calls).toEqual([])
  })

  it('takes gps once, and is still Track to the Axiom', async () => {
    const t = await held()
    await t.poll(2000)
    await t.poll(3000)
    expect(t.calls).toEqual([])
    t.sent.length = 0
    t.bridge.sendStatus()
    expect(t.sent[0].data.slice(2, 4)).toEqual([0x81, 0x01])
  })

  it('a new waypoint: the leg from the boat first (XTE 0), then the route', async () => {
    const t = await held()
    t.box.point = 'B'
    t.box.distance = 900
    await t.poll(5000)
    expect(t.calls).toEqual(['restart leg', 'state route'])
    expect(t.alarm()).toBe(false)
  })

  it('waits until pypilot offers the route', async () => {
    const t = await held()
    t.box.point = 'B'
    t.box.distance = 900
    t.box.offered = false
    await t.poll(5000)
    expect(t.calls).toEqual([])
    t.box.offered = true
    await t.poll(6000)
    expect(t.calls).toEqual(['restart leg', 'state route'])
  })

  it('no new waypoint for 30 s: stays in gps with the alarm; a later one does not turn the boat', async () => {
    const t = await held()
    t.box.behind = true
    await t.poll(2000)
    await t.poll(31_000)
    expect(t.ended()).toBe(false)
    await t.poll(32_500)
    expect(t.ended()).toBe(true)
    expect(t.alarm()).toBe(false)
    t.box.point = 'B'
    t.box.distance = 900
    await t.poll(40_000)
    expect(t.calls).toEqual([])
  })

  // 19 Dec 2026: at 4 kn the 30 s from 50 m off ran out just past the point
  it('the 30 s start when the boat passes the waypoint, however slow', async () => {
    const t = await held()
    await t.poll(100_000)
    expect(t.alarm()).toBe(false)
    t.box.behind = true
    await t.poll(110_000)
    t.box.point = 'B'
    t.box.distance = 900
    await t.poll(135_000)
    expect(t.calls).toEqual(['restart leg', 'state route'])
  })

  it('they also start when the boat goes away from it, loses it, or after 3 minutes', async () => {
    for (const change of ['away', 'gone', 'none'] as const) {
      const t = await held()
      if (change === 'away') t.box.distance = 60
      if (change === 'gone') t.box.point = undefined
      const start = change === 'none' ? 182_000 : 2000
      await t.poll(start)
      await t.poll(start + 31_000)
      t.box.point = 'B'
      t.box.distance = 900
      await t.poll(start + 32_000)
      expect(t.calls).toEqual([])
    }
  })

  it('route complete at once when the plotter closes the route at its end', async () => {
    const t = await held()
    t.box.point = undefined
    await t.poll(2000)
    expect(t.ended()).toBe(false)
    await t.poll(3000)
    expect(t.ended()).toBe(true)
    expect(t.calls).toEqual([]) // still in gps
    // a new route clears it
    t.box.point = 'B'
    t.box.distance = 900
    await t.poll(4000)
    expect(t.calls).toEqual(['restart leg', 'state route'])
    await t.poll(5000)
    t.sent.length = 0
    t.bridge.sendStatus()
    expect(t.sent.filter((m) => m.pgn === PGN.alarm).map((m) => m.data.slice(3, 5))).toEqual([[0, 35]])
  })

  it('route complete when it is closed 100 m off, but not for a Stop far from the waypoint', async () => {
    for (const [distance, want] of [[100, true], [900, false]] as const) {
      const t = setup()
      t.box.distance = distance
      await t.poll(0)
      t.box.point = undefined
      await t.poll(1000)
      await t.poll(2000)
      expect(t.calls).toEqual(['routeLost'])
      expect(t.ended()).toBe(want)
    }
  })

  it('silencing route complete on the Axiom ends it', async () => {
    const t = await held()
    t.box.point = undefined
    await t.poll(2000)
    await t.poll(3000)
    t.bridge.handle({ pgn: PGN.silenceAlarm, src: 0, dst: 255, prio: 7, data: Uint8Array.from([0x3b, 0x9f, 35, 1, 255, 255, 255, 255]) })
    await t.poll(40_000)
    t.sent.length = 0
    t.bridge.sendStatus()
    expect(t.sent.filter((m) => m.pgn === PGN.alarm).map((m) => m.data[3])).toEqual([0])
    expect(t.calls).toEqual([])
  })

  it('another mode chosen meanwhile stays', async () => {
    for (const mode of ['standby', 'compass', 'wind']) {
      const t = await held()
      t.box.mode = mode
      await t.poll(3000)
      t.box.point = 'B'
      await t.poll(4000)
      expect(t.calls).toEqual([])
    }
  })

  it('standby pressed while the leg restarts is not undone', async () => {
    const t = await held()
    t.box.point = 'B'
    t.box.duringRestart = () => void (t.box.mode = 'standby')
    await t.poll(5000)
    expect(t.calls).toEqual(['restart leg'])
  })

  it('Track at the same waypoint does not turn the boat back', async () => {
    const t = await held()
    t.bridge.handle(track)
    await flush()
    expect(t.calls).toEqual([])
    t.box.mode = 'nav' // from another head
    t.box.distance = 70
    await t.poll(4000)
    expect(t.calls).toEqual(['gps'])
  })

  it('passed further off than 50 m: gps too, but a waypoint behind from the start is steered to', async () => {
    const t = setup()
    t.box.distance = 120
    await t.poll(0)
    t.box.behind = true
    await t.poll(1000)
    expect(t.calls).toEqual(['gps'])
    const u = setup()
    u.box.behind = true
    await u.poll(0)
    await u.poll(1000)
    expect(u.calls).toEqual([])
  })

  it('with confirm, the new waypoint waits for the Axiom', async () => {
    const t = await held({ waypointAdvance: 'confirm' })
    t.box.point = 'B'
    t.box.distance = 900
    await t.poll(5000)
    expect(t.calls).toEqual([])
    expect(t.alarm()).toBe(true)
    t.bridge.handle(track)
    await flush()
    expect(t.calls).toEqual(['restart leg', 'state route'])
  })
})

describe('the waypoint in Signal K', () => {
  const DEG = Math.PI / 180
  const app = (lat: number, lon: number) => {
    const v: Record<string, unknown> = {
      'navigation.position': { value: { latitude: lat, longitude: lon } },
      'navigation.courseGreatCircle.nextPoint.position': { value: { latitude: 0, longitude: 0 } },
      'navigation.course.calcValues.bearingTrackTrue.value': 270 * DEG
    }
    return { getSelfPath: (p: string) => v[p] }
  }
  it('distance, and whether it is behind on the leg', () => {
    const before = navigation(app(0, 0.001))
    expect(before.pointDistance!()).toBeCloseTo(111.2, 0)
    expect(before.pointBehind!()).toBe(false)
    expect(navigation(app(0, -0.001)).pointBehind!()).toBe(true)
    expect(navigation({ getSelfPath: () => undefined }).pointDistance!()).toBeUndefined()
  })
})

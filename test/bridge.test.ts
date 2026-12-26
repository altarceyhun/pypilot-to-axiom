import { describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import { Bridge, adjustRadians, modeFor, wrapPi, type Navigation, type Pilot, type PilotStatus } from '../src/pilot/bridge.js'
import { parseLogLine, type N2kMessage, type OutMessage } from '../src/n2k/n2k.js'
import { PGN, PgnErrorCode, PilotMode, decodeAngle, encodeAngle } from '../src/n2k/raymarine.js'
import { EV1 } from './fixtures.js'

const DEG = Math.PI / 180

function setup(status: PilotStatus | undefined, opts: { variation?: number } = {}) {
  const sent: OutMessage[] = []
  const bus = { send: (m: OutMessage) => sent.push(m), address: () => 204 }
  const pilot: Pilot & { calls: string[] } = {
    calls: [],
    status: vi.fn(async () => status),
    setState: vi.fn(async (s: string) => void pilot.calls.push(`state ${s}`)),
    disengage: vi.fn(async () => void pilot.calls.push('disengage')),
    adjust: vi.fn(async (r: number) => void pilot.calls.push(`adjust ${Math.floor(r / DEG)}`)),
    tack: vi.fn(async (d: string) => void pilot.calls.push(`tack ${d}`))
  }
  const nav: Navigation = {
    headingTrue: () => 100 * DEG,
    headingMagnetic: () => undefined,
    variation: () => opts.variation,
    windAngleApparent: () => 40 * DEG,
    windAngleTrue: () => 55 * DEG
  }
  const bridge = new Bridge(bus, pilot, nav, {
    targetReference: 'true',
    sendSeatalkModeDatagram: true,
    log: () => {},
    error: () => {}
  })
  return { bridge, sent, pilot }
}

function msg(line: string): N2kMessage {
  return parseLogLine(line)!.frame
}

// A target command as the head would send it for a given magnetic heading.
function headingCommand(rad: number): N2kMessage {
  const v = encodeAngle(rad)
  return {
    pgn: PGN.groupFunction,
    src: 4,
    dst: 204,
    prio: 3,
    data: Uint8Array.from([0x01, 0x50, 0xff, 0x00, 0xf8, 0x03, 0x01, 0x3b, 0x07, 0x03, 0x04, 0x06, v & 0xff, v >> 8])
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('mode mapping', () => {
  it('maps V2 states to Raymarine pilot modes', () => {
    expect(modeFor(undefined)).toBe(PilotMode.standby)
    expect(modeFor({ state: 'standby', engaged: false, target: null })).toBe(PilotMode.standby)
    expect(modeFor({ state: 'auto', engaged: true, target: 1 })).toBe(PilotMode.auto)
    expect(modeFor({ state: 'gps', engaged: true, target: 1 })).toBe(PilotMode.trackEngaged)
    expect(modeFor({ state: 'wind', engaged: true, target: 1 })).toBe(PilotMode.wind)
    expect(modeFor({ state: 'route', engaged: true, target: 1 })).toBe(PilotMode.trackEngaged)
  })
})

describe('adjustments', () => {
  it('survive the provider flooring the degrees', () => {
    for (const d of [1, -1, 10, -10, 3, -3]) {
      expect(Math.floor(adjustRadians(d) / DEG)).toBe(d)
    }
  })
  it('wrap differences across north', () => {
    expect(wrapPi(359 * DEG - 1 * DEG) / DEG).toBeCloseTo(-2)
    expect(wrapPi(1 * DEG - 359 * DEG) / DEG).toBeCloseTo(2)
  })
})

describe('commands from the head', () => {
  it('auto: acknowledges like the EV-1 and engages over V2', async () => {
    const { bridge, sent, pilot } = setup({ state: 'standby', engaged: false, target: null })
    await bridge.poll()
    bridge.handle({ ...msg(EV1.cmdAuto), src: 4 })
    await flush()
    expect(sent).toEqual([{ pgn: 126208, dst: 4, prio: 3, data: [0x02, 0x63, 0xff, 0x00, 0x00, 0x04, 0x00, 0x00] }])
    expect(pilot.calls).toEqual(['state auto'])
  })

  it('standby disengages', async () => {
    const { bridge, pilot } = setup({ state: 'auto', engaged: true, target: 1 })
    await bridge.poll()
    bridge.handle(msg(EV1.cmdStandby))
    await flush()
    expect(pilot.calls).toEqual(['disengage'])
  })

  it('ignores commands for other addresses', async () => {
    const { bridge, sent, pilot } = setup({ state: 'auto', engaged: true, target: 1 })
    await bridge.poll()
    bridge.handle({ ...msg(EV1.cmdStandby), dst: 7 })
    await flush()
    expect(sent).toEqual([])
    expect(pilot.calls).toEqual([])
  })

  it('without a V2 pilot it answers "PGN not available"', async () => {
    const { bridge, sent } = setup(undefined)
    await bridge.poll()
    bridge.handle(msg(EV1.cmdAuto))
    expect(sent[0].data[4]).toBe(PgnErrorCode.pgnNotAvailable)
  })

  it('a new target becomes an adjustment against the reported target', async () => {
    // true target 120°, variation +5° → the head sees 115° magnetic
    const { bridge, sent, pilot } = setup({ state: 'auto', engaged: true, target: 120 * DEG }, { variation: 5 * DEG })
    await bridge.poll()
    bridge.sendHeading()
    const locked = sent.find((m) => m.pgn === PGN.lockedHeading)!
    expect(decodeAngle(locked.data[5] | (locked.data[6] << 8))! / DEG).toBeCloseTo(115, 1)
    sent.length = 0
    bridge.handle(headingCommand(116 * DEG))
    await flush()
    expect(pilot.calls).toEqual(['adjust 1'])
    // a second +10 right after counts from 116, not from the old 115
    bridge.handle(headingCommand(126 * DEG))
    await flush()
    expect(pilot.calls).toEqual(['adjust 1', 'adjust 10'])
    bridge.handle(headingCommand(116 * DEG))
    await flush()
    expect(pilot.calls).toEqual(['adjust 1', 'adjust 10', 'adjust -10'])
  })

  it('adjusts across north the short way', async () => {
    const { bridge, pilot } = setup({ state: 'auto', engaged: true, target: 359 * DEG })
    await bridge.poll()
    bridge.sendHeading()
    bridge.handle(headingCommand(9 * DEG))
    await flush()
    expect(pilot.calls).toEqual(['adjust 10'])
  })

  it('a target command in standby is refused', async () => {
    const { bridge, sent, pilot } = setup({ state: 'standby', engaged: false, target: null })
    await bridge.poll()
    bridge.sendHeading()
    sent.length = 0
    bridge.handle(headingCommand(10 * DEG))
    await flush()
    expect(pilot.calls).toEqual([])
    expect(sent[0].data[4]).toBe(PgnErrorCode.pgnNotAvailable)
  })

  it('answers pilot configuration requests', async () => {
    const { bridge, sent } = setup({ state: 'standby', engaged: false, target: null })
    bridge.handle(msg(EV1.reqMaxDeviation))
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ pgn: 126720, dst: 0 })
    expect(sent[0].data.slice(0, 4)).toEqual([0x3b, 0x9f, 0x6c, 0x1a])
  })
})

// A wind angle command as signalk-autopilot's Raymarine driver sends it.
function windCommand(rad: number): N2kMessage {
  const v = encodeAngle(rad)
  return {
    pgn: PGN.groupFunction,
    src: 4,
    dst: 204,
    prio: 3,
    data: Uint8Array.from([0x01, 0x41, 0xff, 0x00, 0xf8, 0x03, 0x01, 0x3b, 0x07, 0x03, 0x04, 0x04, v & 0xff, v >> 8])
  }
}

describe('wind mode', () => {
  it('reports a port wind target as its unsigned equivalent', async () => {
    const { bridge, sent } = setup({ state: 'wind', engaged: true, target: -30 * DEG })
    await bridge.poll()
    bridge.sendHeading()
    const w = sent.find((m) => m.pgn === PGN.windDatum)!
    expect(decodeAngle(w.data[2] | (w.data[3] << 8))! / DEG).toBeCloseTo(330, 1)
    expect(decodeAngle(w.data[4] | (w.data[5] << 8))! / DEG).toBeCloseTo(40, 1)
    expect(sent.some((m) => m.pgn === PGN.lockedHeading)).toBe(false)
  })

  it('true wind: the head sees Wind mode and the true wind angle next to the target', async () => {
    const { bridge, sent } = setup({ state: 'wind', engaged: true, target: 50 * DEG, windReference: 'true' })
    await bridge.poll()
    bridge.sendStatus()
    bridge.sendHeading()
    const mode = sent.find((m) => m.pgn === PGN.pilotMode)!
    expect(mode.data[2] | (mode.data[3] << 8)).toBe(PilotMode.wind)
    const w = sent.find((m) => m.pgn === PGN.windDatum)!
    expect(decodeAngle(w.data[2] | (w.data[3] << 8))! / DEG).toBeCloseTo(50, 1)
    expect(decodeAngle(w.data[4] | (w.data[5] << 8))! / DEG).toBeCloseTo(55, 1)
  })

  it('true wind: keys adjust the true wind target the same way', async () => {
    const { bridge, pilot } = setup({ state: 'wind', engaged: true, target: 50 * DEG, windReference: 'true' })
    await bridge.poll()
    bridge.sendHeading()
    bridge.handle(windCommand(60 * DEG))
    await flush()
    expect(pilot.calls).toEqual(['adjust -10'])
  })

  it('angle keys are the default', async () => {
    const { bridge, pilot } = setup({ state: 'wind', engaged: true, target: -148 * DEG })
    await bridge.poll()
    bridge.sendHeading()
    bridge.handle(windCommand(-138 * DEG))
    await flush()
    expect(pilot.calls).toEqual(['adjust -10'])
  })

  it('angle keys: wind from port, angle grows (bear away): boat to starboard', async () => {
    const { bridge, pilot } = setup({ state: 'wind', engaged: true, target: -30 * DEG })
    await bridge.poll()
    bridge.sendHeading()
    bridge.handle(windCommand(-31 * DEG))
    await flush()
    expect(pilot.calls).toEqual(['adjust 1'])
  })

  it('angle keys: wind from starboard, angle grows (bear away): boat to port', async () => {
    const { bridge, pilot } = setup({ state: 'wind', engaged: true, target: 40 * DEG })
    await bridge.poll()
    bridge.sendHeading()
    bridge.handle(windCommand(50 * DEG))
    await flush()
    expect(pilot.calls).toEqual(['adjust -10'])
  })

  // As an EV-1: the angle the head asks for is held, across the bow or the
  // stern too. The keys change the wind angle only.
  it('a key that takes the angle through 0° is held as asked (5° starboard → 5° port)', async () => {
    const { bridge, pilot } = setup({ state: 'wind', engaged: true, target: 5 * DEG })
    await bridge.poll()
    bridge.sendHeading()
    bridge.handle(windCommand(-5 * DEG))
    await flush()
    expect(pilot.calls).toEqual(['adjust 10'])
  })

  it('a key that takes the angle through 180° is held as asked (175° port → 175° starboard)', async () => {
    const { bridge, pilot, sent } = setup({ state: 'wind', engaged: true, target: -175 * DEG })
    await bridge.poll()
    bridge.sendHeading()
    sent.length = 0
    bridge.handle(windCommand(175 * DEG))
    await flush()
    // from 175° port to 175° starboard the boat turns 10° to starboard
    expect(pilot.calls).toEqual(['adjust 10'])
    const w = sent.find((m) => m.pgn === PGN.windDatum)!
    expect(decodeAngle(w.data[2] | (w.data[3] << 8))! / DEG).toBeCloseTo(175, 1)
  })

  // The Axiom adds the key to the unsigned angle it shows: +10 on 148° port
  // (212°) asks for 222°, 138° port. Recorded at anchor 27 Nov 2026.
  it('the Axiom +10 on 148° port: 138° port held, the head told so', async () => {
    const { bridge, pilot, sent } = setup({ state: 'wind', engaged: true, target: -148 * DEG })
    await bridge.poll()
    bridge.sendHeading()
    sent.length = 0
    bridge.handle(windCommand(-138 * DEG))
    await flush()
    expect(pilot.calls).toEqual(['adjust -10'])
    const w = sent.find((m) => m.pgn === PGN.windDatum)!
    expect(decodeAngle(w.data[2] | (w.data[3] << 8))! / DEG).toBeCloseTo(222, 1)
  })

  it('a wind command outside wind mode is refused', async () => {
    const { bridge, sent, pilot } = setup({ state: 'auto', engaged: true, target: 1 })
    await bridge.poll()
    bridge.sendHeading()
    sent.length = 0
    bridge.handle(windCommand(30 * DEG))
    await flush()
    expect(pilot.calls).toEqual([])
    expect(sent[0].data[4]).toBe(PgnErrorCode.pgnNotAvailable)
  })
})

describe('hull type', () => {
  it('answers the head\'s hull type request with a sailing hull', () => {
    const { bridge, sent } = setup({ state: 'standby', engaged: false, target: null })
    // request 126720, Raymarine, Pilot Configuration 0x6c, Hull Type 0x16
    bridge.handle({
      pgn: PGN.groupFunction,
      src: 4,
      dst: 204,
      prio: 3,
      data: Uint8Array.from([0x00, 0x00, 0xef, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x04, 0x01, 0x3b, 0x07, 0x03, 0x04, 0x04, 0x6c, 0x05, 0x16, 0x50])
    })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ pgn: 126720, dst: 4 })
    // as the EV-1 answers it: current, no maximum, minimum, default (power)
    expect(sent[0].data).toEqual([0x3b, 0x9f, 0x6c, 0x16, 0x50, 0x00, 0x52, 0xff, 0xff, 0x00, 0x52, 0x08, 0x52])
  })
})

describe('status to the head', () => {
  it('sends mode and mode datagram', async () => {
    const { bridge, sent } = setup({ state: 'auto', engaged: true, target: 1 })
    await bridge.poll()
    bridge.sendStatus()
    expect(sent.map((m) => m.pgn)).toEqual([65379, 126720])
    expect(sent[0].data.slice(2, 4)).toEqual([0x40, 0x00])
  })

})

describe('one pilot action at a time', () => {
  it('a second command waits until the first is done', async () => {
    const order: string[] = []
    let release!: () => void
    const slow = new Promise<void>((r) => (release = r))
    const status: PilotStatus = { state: 'standby', engaged: false, target: null }
    const pilot: Pilot = {
      status: async () => status,
      setState: async (s) => {
        order.push(`start ${s}`)
        if (order.length === 1) await slow
        order.push(`end ${s}`)
      },
      disengage: async () => void order.push('disengage'),
      adjust: async () => {},
      tack: async () => {}
    }
    const bridge = new Bridge({ send: () => {}, address: () => 204 }, pilot, {
      headingTrue: () => 0,
      headingMagnetic: () => undefined,
      variation: () => 0,
      windAngleApparent: () => 0
    }, { targetReference: 'true', sendSeatalkModeDatagram: false, log: () => {}, error: () => {} })
    await bridge.poll()
    bridge.handle(msg(EV1.cmdAuto))
    bridge.handle(msg(EV1.cmdAuto))
    await flush()
    expect(order).toEqual(['start auto'])
    release()
    await new Promise((r) => setTimeout(r, 10))
    expect(order).toEqual(['start auto', 'end auto', 'start auto', 'end auto'])
  })
})

describe('track', () => {
  // the Axiom's mode command with the mode word swapped
  const cmdMode = (mode: number): N2kMessage => {
    const m = msg(EV1.cmdAuto)
    const data = Uint8Array.from(m.data)
    data[12] = mode & 0xff
    data[13] = mode >> 8
    return { ...m, data }
  }

  it('Track from the head puts the pilot on the route', async () => {
    for (const mode of [PilotMode.track, PilotMode.trackEngaged]) {
      const { bridge, pilot, sent } = setup({ state: 'standby', engaged: false, target: null })
      await bridge.poll()
      bridge.handle(cmdMode(mode))
      await flush()
      expect(pilot.calls).toEqual(['state route'])
      expect(sent[0].data[4]).toBe(PgnErrorCode.acknowledge)
    }
  })

  it('reports a pilot on the route as Track', () => {
    expect(modeFor({ state: 'route', engaged: true, target: 1 })).toBe(PilotMode.trackEngaged)
  })
})

describe('route watch', () => {
  // A pilot on the route and a destination that can be taken away, as Stop
  // goto on the Axiom does.
  function onRoute() {
    let status: PilotStatus = { state: 'route', engaged: true, target: 118 * DEG }
    let destination = true
    const calls: string[] = []
    const pilot: Pilot = {
      status: async () => status,
      setState: async (s) => {
        calls.push(`state ${s}`)
        status = { state: s, engaged: true, target: 134 * DEG }
      },
      disengage: async () => void calls.push('disengage'),
      adjust: async () => {},
      tack: async () => {},
      routeLost: async () => {
        calls.push('routeLost')
        status = { state: 'auto', engaged: true, target: 134 * DEG }
      }
    }
    const nav: Navigation = {
      headingTrue: () => 134 * DEG,
      headingMagnetic: () => undefined,
      variation: () => 0,
      windAngleApparent: () => 40 * DEG,
      hasDestination: () => destination
    }
    const bridge = new Bridge({ send: () => {}, address: () => 204 }, pilot, nav, {
      targetReference: 'true',
      sendSeatalkModeDatagram: false,
      log: () => {},
      error: () => {}
    })
    return {
      bridge,
      calls,
      drop: () => (destination = false),
      set: (s: PilotStatus) => (status = s)
    }
  }

  it('holds the current heading when the destination goes, after two polls', async () => {
    const r = onRoute()
    await r.bridge.poll()
    r.drop()
    await r.bridge.poll()
    expect(r.calls).toEqual([])
    await r.bridge.poll()
    await flush()
    expect(r.calls).toEqual(['routeLost'])
    // once, not on every poll after
    await r.bridge.poll()
    await r.bridge.poll()
    await flush()
    expect(r.calls).toEqual(['routeLost'])
  })

  it('holds the current heading when pypilot drops out of nav on its own', async () => {
    const r = onRoute()
    await r.bridge.poll()
    r.set({ state: 'auto', engaged: true, target: 72 * DEG })
    await r.bridge.poll()
    await r.bridge.poll()
    await flush()
    expect(r.calls).toEqual(['routeLost'])
  })

  // 26 Dec 2026, under way: gps chosen in Signal K was turned into compass.
  it('leaves a mode chosen elsewhere alone, and watches again once back on the route', async () => {
    for (const state of ['gps', 'wind']) {
      const r = onRoute()
      await r.bridge.poll()
      r.set({ state, engaged: true, target: 134 * DEG, chosen: true })
      for (let i = 0; i < 4; i++) await r.bridge.poll()
      await flush()
      expect(r.calls).toEqual([])
      r.set({ state: 'route', engaged: true, target: 118 * DEG, chosen: true })
      await r.bridge.poll()
      r.set({ state: 'gps', engaged: true, target: 72 * DEG, chosen: false })
      await r.bridge.poll()
      await r.bridge.poll()
      await flush()
      expect(r.calls).toEqual(['routeLost'])
    }
  })

  it('a chosen route that loses its destination is still a lost route', async () => {
    const r = onRoute()
    r.set({ state: 'route', engaged: true, target: 118 * DEG, chosen: true })
    await r.bridge.poll()
    r.drop()
    await r.bridge.poll()
    await r.bridge.poll()
    await flush()
    expect(r.calls).toEqual(['routeLost'])
  })

  it('leaves a mode the head asked for alone', async () => {
    const r = onRoute()
    await r.bridge.poll()
    r.bridge.handle(msg(EV1.cmdAuto))
    await flush()
    await r.bridge.poll()
    await r.bridge.poll()
    await flush()
    expect(r.calls).toEqual(['state auto'])
  })

  it('leaves the pilot alone when set off', async () => {
    const calls: string[] = []
    const pilot: Pilot = {
      status: async () => ({ state: 'route', engaged: true, target: 1 }),
      setState: async () => {},
      disengage: async () => {},
      adjust: async () => {},
      tack: async () => {},
      routeLost: async () => void calls.push('routeLost')
    }
    let destination = true
    const nav: Navigation = {
      headingTrue: () => 0,
      headingMagnetic: () => undefined,
      variation: () => 0,
      windAngleApparent: () => 0,
      hasDestination: () => destination
    }
    const bridge = new Bridge({ send: () => {}, address: () => 204 }, pilot, nav, {
      targetReference: 'true',
      sendSeatalkModeDatagram: false,
      routeLost: 'off',
      log: () => {},
      error: () => {}
    })
    await bridge.poll()
    destination = false
    await bridge.poll()
    await bridge.poll()
    await flush()
    expect(calls).toEqual([])
  })

  it('does nothing once the pilot is in standby', async () => {
    const r = onRoute()
    await r.bridge.poll()
    r.set({ state: 'standby', engaged: false, target: null })
    r.drop()
    await r.bridge.poll()
    await r.bridge.poll()
    await flush()
    expect(r.calls).toEqual([])
  })
})

describe('127237 Heading/Track Control from the bridge', () => {
  const decode = (m: OutMessage) => {
    const { FromPgn } = createRequire(import.meta.url)('@canboat/canboatjs')
    return new FromPgn({}).parsePgnData({ pgn: m.pgn, src: 204, dst: 255, prio: 2 }, m.data.length, Buffer.from(m.data), true).fields
  }

  it('auto: heading control, the target and heading magnetic, the rudder limit', async () => {
    const { bridge, sent } = setup({ state: 'auto', engaged: true, target: 110 * DEG }, { variation: -3 * DEG })
    await bridge.poll()
    sent.length = 0
    // pypilot's rudder.range
    ;(bridge as unknown as { opts: { rudderLimit?: () => number } }).opts.rudderLimit = () => 25 * DEG
    bridge.sendHeadingTrackControl()
    const f = decode(sent.find((m) => m.pgn === 127237)!)
    expect(f.steeringMode).toBe('Heading Control')
    expect(f.headingToSteerCourse / DEG).toBeCloseTo(113, 1)
    expect(f.vesselHeading / DEG).toBeCloseTo(103, 1)
    expect(f.rudderLimit / DEG).toBeCloseTo(25, 1)
  })

  it('route: track control; standby: main steering', async () => {
    const route = setup({ state: 'route', engaged: true, target: 1 })
    await route.bridge.poll()
    route.bridge.sendHeadingTrackControl()
    expect(decode(route.sent.find((m) => m.pgn === 127237)!).steeringMode).toBe('Track Control')
    const standby = setup({ state: 'standby', engaged: false, target: null })
    await standby.bridge.poll()
    standby.bridge.sendHeadingTrackControl()
    expect(decode(standby.sent.find((m) => m.pgn === 127237)!).steeringMode).toBe('Main Steering')
  })

})

// The Axiom's Tack to port in wind mode, recorded at anchor on 27 Nov 2026:
// 126208 command for 65379, mode 0xffff (unchanged), sub-mode 3.
describe('tack keys', () => {
  const tackCommand = (sub: number): N2kMessage => ({
    pgn: PGN.groupFunction,
    src: 0,
    dst: 204,
    prio: 3,
    data: Uint8Array.from([0x01, 0x63, 0xff, 0x00, 0xf8, 0x04, 0x01, 0x3b, 0x07, 0x03, 0x04, 0x04, 0xff, 0xff, 0x05, sub, 0x00])
  })

  it('Tack to port (sub-mode 3) tacks to port, whatever side the wind is on', async () => {
    const { bridge, pilot } = setup({ state: 'wind', engaged: true, target: -168 * DEG })
    await bridge.poll()
    bridge.handle(tackCommand(3))
    await flush()
    expect(pilot.calls).toEqual(['tack port'])
  })

  it('Tack to starboard (sub-mode 4) tacks to starboard', async () => {
    const { bridge, pilot } = setup({ state: 'wind', engaged: true, target: 40 * DEG })
    await bridge.poll()
    bridge.handle(tackCommand(4))
    await flush()
    expect(pilot.calls).toEqual(['tack starboard'])
  })

  it('no tack in standby', async () => {
    const { bridge, pilot, sent } = setup({ state: 'standby', engaged: false, target: null })
    await bridge.poll()
    bridge.handle(tackCommand(3))
    await flush()
    expect(pilot.calls).toEqual([])
    expect(sent.some((m) => m.pgn === PGN.groupFunction && m.data[0] === 0x02 && m.data[4] !== 0)).toBe(true)
  })

  it('the recorded frame is the one the test sends', () => {
    expect(Buffer.from(tackCommand(3).data).toString('hex')).toBe('0163ff00f804013b07030404ffff050300')
  })
})

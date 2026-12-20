// Pilot alarms, waypoint advance and gps mode, against messages recorded
// between an Axiom (address 6) and an EV-1 (address 204) on 5 Dec 2026.

import { describe, expect, it, vi } from 'vitest'
import { Alarms, OffCourse } from '../src/pilot/alarms.js'
import { Bridge, type BridgeOptions, type Navigation, type Pilot, type PilotStatus } from '../src/pilot/bridge.js'
import { driveFault } from '../src/pilot/pypilot.js'
import type { N2kMessage, OutMessage } from '../src/n2k/n2k.js'
import { AlarmId, AlarmStatus, PGN, PilotMode, alarmMessage } from '../src/n2k/raymarine.js'

const DEG = Math.PI / 180
const hex = (s: string): number[] => s.split(' ').map((b) => parseInt(b, 16))

// As recorded.
const EV1 = {
  driveStoppedActive: '3b 9f ff 01 1e 01 00 00',
  driveStoppedSilenced: '3b 9f ff 02 1e 01 00 00',
  driveStoppedClear: '3b 9f ff 00 1e 01 00 00',
  waypointActive: '3b 9f ff 01 1d 01 00 00',
  trackWaitingMode: '3b 9f 80 01 11 00'
}
const AXIOM = {
  silenceWaypoint: '3b 9f 1d 01 ff ff ff ff',
  silenceDriveStopped: '3b 9f 1e 01 ff ff ff ff',
  track: '01 63 ff 00 f8 04 01 3b 07 03 04 04 81 01 05 ff ff',
  auto: '01 63 ff 00 f8 04 01 3b 07 03 04 04 40 00 05 ff ff'
}

function silence(data: string): N2kMessage {
  return { pgn: PGN.silenceAlarm, src: 6, dst: 255, prio: 7, data: Uint8Array.from(hex(data)) }
}
function command(data: string): N2kMessage {
  return { pgn: PGN.groupFunction, src: 6, dst: 204, prio: 3, data: Uint8Array.from(hex(data)) }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

function setup(first: PilotStatus, opts: Partial<BridgeOptions> = {}, navOpts: { destination?: boolean } = {}) {
  const sent: OutMessage[] = []
  const bus = { send: (m: OutMessage) => sent.push(m), address: () => 204 }
  const box = { status: first, point: 'A' as string | undefined }
  const calls: string[] = []
  const pilot: Pilot = {
    status: vi.fn(async () => box.status),
    setState: vi.fn(async (s: string) => void calls.push(`state ${s}`)),
    setMode: vi.fn(async (m: string) => void calls.push(`mode ${m}`)),
    disengage: vi.fn(async () => void calls.push('disengage')),
    adjust: vi.fn(async () => {}),
    tack: vi.fn(async () => {}),
    routeLost: vi.fn(async () => void calls.push('routeLost'))
  }
  const nav: Navigation = {
    headingTrue: () => 100 * DEG,
    headingMagnetic: () => undefined,
    variation: () => 0,
    windAngleApparent: () => undefined,
    hasDestination: () => navOpts.destination ?? true,
    nextPoint: () => box.point
  }
  const bridge = new Bridge(bus, pilot, nav, { targetReference: 'true', sendSeatalkModeDatagram: false, log: () => {}, error: () => {}, ...opts })
  return { bridge, sent, box, calls }
}

const alarmsSent = (sent: OutMessage[]) => sent.filter((m) => m.pgn === PGN.alarm).map((m) => m.data)
const modeSent = (sent: OutMessage[]) => sent.filter((m) => m.pgn === PGN.pilotMode).map((m) => m.data.slice(0, 6))

describe('alarm messages', () => {
  it('byte for byte as the EV-1 sends them', () => {
    expect(alarmMessage(AlarmId.pilotDriveStopped, AlarmStatus.active).data).toEqual(hex(EV1.driveStoppedActive))
    expect(alarmMessage(AlarmId.pilotDriveStopped, AlarmStatus.silenced).data).toEqual(hex(EV1.driveStoppedSilenced))
    expect(alarmMessage(AlarmId.pilotWaypointAdvance, AlarmStatus.active).data).toEqual(hex(EV1.waypointActive))
  })

  it('on once a second, silenced, then clear three times', () => {
    const a = new Alarms()
    expect(a.raise(30)?.data).toEqual(hex(EV1.driveStoppedActive))
    expect(a.raise(30)).toBeUndefined()
    expect(a.tick().map((m) => m.data)).toEqual([hex(EV1.driveStoppedActive)])
    expect(a.silence(30)).toBe(true)
    expect(a.raise(30)).toBeUndefined()
    expect(a.tick().map((m) => m.data)).toEqual([hex(EV1.driveStoppedSilenced)])
    a.clear(30)
    expect(a.isOn(30)).toBe(false)
    for (let i = 0; i < 3; i++) expect(a.tick().map((m) => m.data)).toEqual([hex(EV1.driveStoppedClear)])
    expect(a.tick()).toEqual([])
    expect(a.silence(30)).toBe(false)
  })
})

describe('off course', () => {
  const reading = (heading: number, target = 100, extra = {}) => ({
    steering: true,
    target: target * DEG,
    heading: heading * DEG,
    mode: 'auto',
    ...extra
  })

  it('only after the delay, quiet after a mode change, and with hysteresis', () => {
    const oc = new OffCourse({ limit: 20 * DEG, delay: 10_000, quiet: 30_000 })
    expect(oc.update(reading(130), 0)).toBe(false) // mode change: quiet
    expect(oc.update(reading(130), 30_000)).toBe(false) // 30° off, delay starts
    expect(oc.update(reading(130), 39_000)).toBe(false)
    expect(oc.update(reading(130), 40_000)).toBe(true)
    expect(oc.update(reading(117), 41_000)).toBe(true) // 17°: still on
    expect(oc.update(reading(114), 42_000)).toBe(false) // under 15°
  })

  it('a wave over the limit shorter than the delay is nothing', () => {
    const oc = new OffCourse({ limit: 20 * DEG, delay: 10_000, quiet: 0 })
    oc.update(reading(100), 0)
    expect(oc.update(reading(125), 1000)).toBe(false)
    expect(oc.update(reading(105), 5000)).toBe(false)
    expect(oc.update(reading(125), 9000)).toBe(false)
    expect(oc.update(reading(125), 18_000)).toBe(false)
    expect(oc.update(reading(125), 19_000)).toBe(true)
  })

  it('not while turning to a new target or tacking, nor in wind mode', () => {
    const oc = new OffCourse({ limit: 20 * DEG, delay: 0, quiet: 30_000 })
    oc.update(reading(100), 0)
    expect(oc.update(reading(100, 100), 40_000)).toBe(false)
    expect(oc.update(reading(100, 130), 41_000)).toBe(false) // new target: quiet
    expect(oc.update(reading(100, 130), 71_000)).toBe(true)
    expect(oc.update(reading(100, 130, { tacking: true }), 72_000)).toBe(false)
    expect(oc.update(reading(50, 130, { steering: false }), 200_000)).toBe(false)
  })

  it('the bridge raises Pilot Off Course and the Axiom silences it', async () => {
    const { bridge, sent, box } = setup(
      { state: 'auto', engaged: true, target: 100 * DEG, heading: 140 * DEG, mode: 'compass' },
      { offCourse: { limit: 20 * DEG, delay: 0, quiet: 0 } }
    )
    await bridge.poll()
    expect(alarmsSent(sent)).toEqual([hex('3b 9f ff 01 14 01 00 00')])
    bridge.handle(silence('3b 9f 14 01 ff ff ff ff'))
    sent.length = 0
    bridge.sendStatus()
    expect(alarmsSent(sent)).toEqual([hex('3b 9f ff 02 14 01 00 00')])
    box.status = { ...box.status, heading: 101 * DEG }
    await bridge.poll()
    sent.length = 0
    bridge.sendStatus()
    expect(alarmsSent(sent)).toEqual([hex('3b 9f ff 00 14 01 00 00')])
  })
})

describe('drive stopped', () => {
  it('on a drive fault while engaged, until pypilot no longer reports it', async () => {
    const { bridge, sent, box } = setup({ state: 'auto', engaged: true, target: 1, driveFault: 'OVERCURRENT_FAULT' }, { driveStoppedAlarm: true })
    await bridge.poll()
    expect(alarmsSent(sent)).toEqual([hex(EV1.driveStoppedActive)])
    // pypilot drops out; the alarm stays while the fault does
    box.status = { state: 'standby', engaged: false, target: null, driveFault: 'OVERCURRENT_FAULT' }
    await bridge.poll()
    bridge.handle(silence(AXIOM.silenceDriveStopped))
    sent.length = 0
    bridge.sendStatus()
    expect(alarmsSent(sent)).toEqual([hex(EV1.driveStoppedSilenced)])
    box.status = { state: 'standby', engaged: false, target: null, driveFault: '' }
    await bridge.poll()
    sent.length = 0
    bridge.sendStatus()
    expect(alarmsSent(sent)).toEqual([hex(EV1.driveStoppedClear)])
  })

  it('not for a fault in standby, nor when turned off', async () => {
    const a = setup({ state: 'standby', engaged: false, target: null, driveFault: 'BADVOLTAGE_FAULT' }, { driveStoppedAlarm: true })
    await a.bridge.poll()
    expect(alarmsSent(a.sent)).toEqual([])
    const b = setup({ state: 'auto', engaged: true, target: 1, driveFault: 'BADVOLTAGE_FAULT' })
    await b.bridge.poll()
    expect(alarmsSent(b.sent)).toEqual([])
  })

  it('pypilot servo.flags: only the faults that stop the drive', () => {
    expect(driveFault('SYNC ENGAGED OVERCURRENT_FAULT MAX_RUDDER_FAULT')).toBe('OVERCURRENT_FAULT')
    expect(driveFault('PORT_PIN_FAULT MIN_RUDDER_FAULT SATURATED')).toBe('')
    expect(driveFault('DRIVER_TIMEOUT BADVOLTAGE_FAULT')).toBe('DRIVER_TIMEOUT BADVOLTAGE_FAULT')
    expect(driveFault(undefined)).toBe('')
  })
})

describe('waypoint advance', () => {
  const ROUTE: PilotStatus = { state: 'route', engaged: true, target: 1, mode: 'nav' }
  const HELD: PilotStatus = { state: 'auto', engaged: true, target: 1, mode: 'compass' }

  async function advance(how: 'confirm' | 'hold' | 'auto') {
    const t = setup(ROUTE, { waypointAdvance: how })
    await t.bridge.poll()
    t.box.point = 'B'
    await t.bridge.poll()
    // pypilot has left nav by the time the hold is done
    t.box.status = how === 'auto' ? ROUTE : HELD
    await flush()
    await t.bridge.poll()
    return t
  }

  it('confirm: holds the heading, Track waiting (as the EV-1), Way Point Advance until silenced', async () => {
    const { bridge, sent, calls } = await advance('confirm')
    expect(calls).toEqual(['routeLost'])
    expect(alarmsSent(sent)).toEqual([hex(EV1.waypointActive)])
    sent.length = 0
    bridge.sendStatus()
    expect(modeSent(sent)).toEqual([hex(EV1.trackWaitingMode)])
    bridge.handle(silence(AXIOM.silenceWaypoint))
    await flush()
    expect(calls).toEqual(['routeLost', 'state route'])
    sent.length = 0
    bridge.sendStatus()
    expect(modeSent(sent)[0].slice(2, 4)).toEqual([PilotMode.auto, 0])
  })

  it('confirm: Track from the Axiom confirms too; Auto stays on the heading', async () => {
    const a = await advance('confirm')
    a.bridge.handle(command(AXIOM.track))
    await flush()
    expect(a.calls).toEqual(['routeLost', 'state route'])
    const b = await advance('confirm')
    b.bridge.handle(command(AXIOM.auto))
    await flush()
    expect(b.calls).toEqual(['routeLost', 'state auto'])
    b.sent.length = 0
    b.bridge.sendStatus()
    expect(alarmsSent(b.sent)).toEqual([hex('3b 9f ff 00 1d 01 00 00')])
  })

  it('confirm: Track from another head confirms it, and the next advance asks again', async () => {
    const { bridge, sent, calls, box } = await advance('confirm')
    box.status = ROUTE
    await bridge.poll()
    sent.length = 0
    bridge.sendStatus()
    expect(modeSent(sent)[0].slice(2, 4)).toEqual([0x81, 0x01])
    expect(alarmsSent(sent)).toEqual([hex('3b 9f ff 00 1d 01 00 00')])
    expect(calls).toEqual(['routeLost'])
    box.point = 'C'
    await bridge.poll()
    expect(calls).toEqual(['routeLost', 'routeLost'])
    expect(alarmsSent(sent).at(-1)).toEqual(hex(EV1.waypointActive))
  })

  it('confirm: wind from another head drops the wait; holding on keeps it', async () => {
    const { bridge, sent, calls, box } = await advance('confirm')
    await bridge.poll()
    bridge.sendStatus()
    expect(modeSent(sent).at(-1)).toEqual(hex(EV1.trackWaitingMode))
    box.status = { state: 'wind', engaged: true, target: 1, mode: 'wind' }
    await bridge.poll()
    bridge.handle(silence(AXIOM.silenceWaypoint))
    await flush()
    expect(calls).toEqual(['routeLost'])
  })

  it('hold: holds the heading with the alarm; silencing does not go back to the route', async () => {
    const { bridge, sent, calls } = await advance('hold')
    expect(calls).toEqual(['routeLost'])
    sent.length = 0
    bridge.sendStatus()
    expect(modeSent(sent)[0].slice(2, 4)).toEqual([PilotMode.auto, 0])
    bridge.handle(silence(AXIOM.silenceWaypoint))
    await flush()
    expect(calls).toEqual(['routeLost'])
  })

  it('auto: the pilot follows the new waypoint at once', async () => {
    const { sent, calls } = await advance('auto')
    expect(calls).toEqual([])
    expect(alarmsSent(sent)).toEqual([])
  })
})

describe('gps mode', () => {
  it('Track without a destination engages pypilot gps; with one, the route', async () => {
    const a = setup({ state: 'standby', engaged: false, target: null }, {}, { destination: false })
    await a.bridge.poll()
    a.bridge.handle(command(AXIOM.track))
    await flush()
    expect(a.calls).toEqual(['mode gps'])
    const b = setup({ state: 'standby', engaged: false, target: null })
    await b.bridge.poll()
    b.bridge.handle(command(AXIOM.track))
    await flush()
    expect(b.calls).toEqual(['state route'])
  })

  // 19 Dec 2026, under way: told 385, the Axiom took itself to be in Track
  // when a route was started, and did not send Track.
  it('pypilot gps with a destination is reported as Auto, and Track takes the route', async () => {
    const nav = { destination: false }
    const { bridge, sent, calls } = setup({ state: 'gps', engaged: true, target: 1, mode: 'gps' }, {}, nav)
    await bridge.poll()
    nav.destination = true
    await bridge.poll()
    bridge.sendStatus()
    expect(modeSent(sent)[0].slice(2, 4)).toEqual([0x40, 0x00])
    expect(calls).toEqual([]) // the boat does not turn by itself
    bridge.handle(command(AXIOM.track))
    await flush()
    expect(calls).toEqual(['state route'])
  })

  it('pypilot gps without a destination is reported as 385', async () => {
    const { bridge, sent } = setup({ state: 'gps', engaged: true, target: 1, mode: 'gps' }, {}, { destination: false })
    await bridge.poll()
    bridge.sendStatus()
    expect(modeSent(sent)[0].slice(2, 4)).toEqual([0x81, 0x01])
  })
})

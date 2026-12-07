// The Axiom's pilot set-up page, against messages recorded between an Axiom
// (address 6) and an EV-1 (address 204) on 5 Dec 2026.

import { describe, expect, it, vi } from 'vitest'
import { Bridge, type Navigation, type Pilot, type PilotStatus } from '../src/pilot/bridge.js'
import type { N2kMessage, OutMessage } from '../src/n2k/n2k.js'
import { HullType, PGN, PgnErrorCode, PilotMode } from '../src/n2k/raymarine.js'

const DEG = Math.PI / 180

const hex = (s: string): number[] => s.split(' ').map((b) => parseInt(b, 16))

// Group functions from the Axiom to the EV-1, as recorded.
const REC = {
  setupMode: '01 63 ff 00 f8 04 01 3b 07 03 04 04 60 00 05 ff ff',
  standby: '01 63 ff 00 f8 04 01 3b 07 03 04 04 00 00 05 ff ff',
  reqCatalog: '00 00 ef 01 ff ff ff ff ff ff 04 01 3b 07 03 04 04 6b 05 00 00',
  reqPage1: '00 00 ef 01 ff ff ff ff ff ff 04 01 3b 07 03 04 04 6b 05 01 28',
  reqHullChoices: '00 00 ef 01 ff ff ff ff ff ff 04 01 3b 07 03 04 04 6b 05 16 50',
  reqHull: '00 00 ef 01 ff ff ff ff ff ff 04 01 3b 07 03 04 04 6c 05 16 50',
  reqLock: '00 00 ef 01 ff ff ff ff ff ff 04 01 3b 07 03 04 04 6c 05 12 50',
  reqPolled: '00 00 ef 01 ff ff ff ff ff ff 04 01 3b 07 03 04 04 6c 05 0f 50',
  setHullCatamaran: '01 00 ef 01 f8 05 01 3b 07 03 04 04 6c 05 16 50 06 02 52',
  setCompassPlus1: '01 00 ef 01 f8 05 01 3b 07 03 04 04 6c 05 15 50 06 af 00',
  unlock: '01 00 ef 01 f8 05 01 3b 07 03 04 04 6c 05 12 50 06 00',
  lock: '01 00 ef 01 f8 05 01 3b 07 03 04 04 6c 05 12 50 06 01',
  setRudderLimit29: '01 00 ef 01 f8 05 01 3b 07 03 04 04 6c 05 02 50 06 c5 13',
  setDriveType: '01 00 ef 01 f8 05 01 3b 07 03 04 04 6c 05 17 50 06 03 51'
}

// EV-1 answers, as recorded (after 3b 9f).
const EV1 = {
  ackMode: '02 63 ff 00 00 04 00 00',
  ackSetting: '02 00 ef 01 00 05 00 00 f0',
  catalog: '6b 00 00 04 09 00 05 00 02 50 06 00',
  hullChoices: '6b 16 50 06 08 52 03 52 05 52 00 52 01 52 02 52',
  hullPower: '6c 16 50 08 52 ff ff 00 52 08 52',
  lockOn: '6c 12 50 01 01 00 01',
  polled0f: '6c 0f 50 01 01 00 01'
}

function from(data: string): N2kMessage {
  return { pgn: PGN.groupFunction, src: 6, dst: 204, prio: 3, data: Uint8Array.from(hex(data)) }
}

function setup(status: PilotStatus, values: Record<string, number> = {}, hullType: number = HullType.power, offline = false) {
  const sent: OutMessage[] = []
  const bus = { send: (m: OutMessage) => sent.push(m), address: () => 204 }
  const sets: [string, number][] = []
  const pilot: Pilot = {
    status: vi.fn(async () => status),
    setState: vi.fn(async () => {}),
    disengage: vi.fn(async () => {}),
    adjust: vi.fn(async () => {}),
    tack: vi.fn(async () => {}),
    setting: (name) => values[name],
    set: (name, value) => {
      if (offline) throw new Error('pypilot not connected')
      sets.push([name, value])
      values[name] = value
    }
  }
  const nav: Navigation = {
    headingTrue: () => 100 * DEG,
    headingMagnetic: () => undefined,
    variation: () => 0,
    windAngleApparent: () => undefined
  }
  const bridge = new Bridge(bus, pilot, nav, {
    targetReference: 'true',
    sendSeatalkModeDatagram: false,
    hullType,
    log: () => {},
    error: () => {}
  })
  return { bridge, sent, sets }
}

const STANDBY: PilotStatus = { state: 'standby', engaged: false, target: null }
const body = (m: OutMessage) => m.data.slice(2)

describe('opening the set-up page', () => {
  it('acknowledges pilot mode 96 as the EV-1 does and reports it', async () => {
    const { bridge, sent } = setup(STANDBY)
    await bridge.poll()
    bridge.handle(from(REC.setupMode))
    expect(sent[0]).toMatchObject({ pgn: PGN.groupFunction, dst: 6 })
    expect(sent[0].data).toEqual(hex(EV1.ackMode))
    expect(sent[1]).toMatchObject({ pgn: PGN.pilotMode })
    expect(sent[1].data.slice(2, 4)).toEqual([0x60, 0x00])
    sent.length = 0
    bridge.sendStatus()
    expect(sent[0].data.slice(2, 4)).toEqual([0x60, 0x00])
  })

  it('closes with standby from the Axiom', async () => {
    const { bridge, sent } = setup(STANDBY)
    await bridge.poll()
    bridge.handle(from(REC.setupMode))
    bridge.handle(from(REC.standby))
    sent.length = 0
    bridge.sendStatus()
    expect(sent[0].data.slice(2, 4)).toEqual([0x00, 0x00])
  })

  it('is refused while the pilot steers', async () => {
    const { bridge, sent } = setup({ state: 'auto', engaged: true, target: 1 })
    await bridge.poll()
    bridge.handle(from(REC.setupMode))
    expect(sent[0].data[4]).toBe(PgnErrorCode.pgnNotAvailable)
    sent.length = 0
    bridge.sendStatus()
    expect(sent[0].data.slice(2, 4)).toEqual([PilotMode.auto, 0x00])
  })
})

// Every setting the Axiom asked the EV-1 for when the page opened; it shows
// the page only once all have answered.
const ASKED_ON_OPEN = [
  0x02, 0x03, 0x04, 0x06, 0x08, 0x0b, 0x0c, 0x0f, 0x10, 0x11, 0x12, 0x14, 0x15, 0x16, 0x17, 0x19, 0x1a, 0x1b, 0x1d, 0x21, 0x22, 0x23, 0x24, 0x25,
  0x26, 0x27
]

describe('page load', () => {
  it('every setting the Axiom asks for when the page opens is answered', () => {
    const { bridge, sent } = setup(STANDBY, { 'ap.tack.angle': 100, 'rudder.range': 30 })
    for (const id of ASKED_ON_OPEN) {
      const h = id.toString(16).padStart(2, '0')
      bridge.handle(from(`00 00 ef 01 ff ff ff ff ff ff 04 01 3b 07 03 04 04 6c 05 ${h} 50`))
    }
    expect(sent.map((m) => body(m).slice(0, 3))).toEqual(ASKED_ON_OPEN.map((id) => [0x6c, id, 0x50]))
  })
})

describe('catalog', () => {
  it('header and hull type choices byte for byte', () => {
    const { bridge, sent } = setup(STANDBY)
    bridge.handle(from(REC.reqCatalog))
    bridge.handle(from(REC.reqHullChoices))
    expect(sent[0]).toMatchObject({ pgn: PGN.seatalk, dst: 6 })
    expect(body(sent[0])).toEqual(hex(EV1.catalog))
    expect(body(sent[1])).toEqual(hex(EV1.hullChoices))
  })

  it('drive type choices as the EV-1 lists them', () => {
    const { bridge, sent } = setup(STANDBY)
    bridge.handle(from('00 00 ef 01 ff ff ff ff ff ff 04 01 3b 07 03 04 04 6b 05 17 50'))
    expect(body(sent[0])).toEqual(hex('6b 17 50 0e 00 51 01 51 03 51 04 51 05 51 09 51 0a 51 0c 51 0d 51 0e 51 0f 51 10 51 11 51 12 51'))
  })

  it('page 1 lists only the rudder limit', () => {
    const { bridge, sent } = setup(STANDBY)
    bridge.handle(from(REC.reqPage1))
    expect(body(sent[0])).toEqual(hex('6b 01 28 01 02 50'))
  })
})

describe('settings', () => {
  it('hull type and calibration lock as the EV-1 reports them', () => {
    const { bridge, sent } = setup(STANDBY)
    bridge.handle(from(REC.reqHull))
    bridge.handle(from(REC.reqLock))
    bridge.handle(from(REC.reqPolled))
    expect(body(sent[0])).toEqual(hex(EV1.hullPower))
    expect(body(sent[1])).toEqual(hex(EV1.lockOn))
    expect(body(sent[2])).toEqual(hex(EV1.polled0f))
  })

  it('the hull type is the plugin Boat type, not written', () => {
    const { bridge, sent } = setup(STANDBY, {}, HullType.sail)
    bridge.handle(from(REC.setHullCatamaran))
    expect(sent[0].data[4]).toBe(PgnErrorCode.notSupported)
    expect(body(sent[1]).slice(0, 5)).toEqual(hex('6c 16 50 00 52'))
  })

  it('the rudder limit is written to pypilot, the lock does not matter', () => {
    const { bridge, sent, sets } = setup(STANDBY, { 'rudder.range': 30 })
    bridge.handle(from(REC.setRudderLimit29))
    expect(sent[0].data).toEqual(hex(EV1.ackSetting))
    expect(sets).toEqual([['rudder.range', 29]])
    sent.length = 0
    bridge.handle(from(REC.unlock))
    expect(sent[0].data[4]).toBe(PgnErrorCode.notSupported)
  })

  it('auto turn angle answered in pypilot degrees, not written', () => {
    const { bridge, sent, sets } = setup(STANDBY, { 'ap.tack.angle': 100 })
    bridge.handle(from('00 00 ef 01 ff ff ff ff ff ff 04 01 3b 07 03 04 04 6c 05 11 50'))
    const tack = body(sent[0])
    expect((tack[3] | (tack[4] << 8)) / 10000 / DEG).toBeCloseTo(100, 1)
    bridge.handle(from('01 00 ef 01 f8 05 01 3b 07 03 04 04 6c 05 11 50 06 c2 46'))
    expect(sets).toEqual([])
  })
})

describe('data source query', () => {
  // The Axiom asks every Raymarine device this (126720 f0 7c). A device
  // that does not answer is taken for a legacy one, and the Axiom then
  // refuses manual data source selection for the whole network.
  it('answers as the EV-1 does', () => {
    const { bridge, sent } = setup(STANDBY)
    bridge.handle(from('00 00 ef 01 ff ff ff ff ff ff 05 01 3b 07 03 04 04 f0 05 7c 06 00'))
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ pgn: PGN.seatalk, dst: 6 })
    expect(sent[0].data).toEqual(hex('3b 9f f0 7c 00 02 06 01 07 01'))
  })
})

describe('MDS queries from our Axiom', () => {
  it('answers f0 85 as the SeaTalk-STNG converter does', () => {
    const { bridge, sent } = setup(STANDBY)
    bridge.handle(from('00 00 ef 01 ff ff ff ff ff ff 04 01 3b 07 03 04 04 f0 85 05 00'))
    expect(sent.map((m) => m.data)).toEqual([hex('3b 9f f0 85 00 00 00 02 00 01')])
    expect(sent[0]).toMatchObject({ pgn: PGN.seatalk, dst: 6 })
  })

  it('answers sub-command 01 with no data types of its own', () => {
    const { bridge, sent } = setup(STANDBY)
    bridge.handle(from('00 00 ef 01 ff ff ff ff ff ff 04 01 3b 07 03 04 04 f0 85 05 01'))
    expect(sent.map((m) => m.data)).toEqual([hex('3b 9f f0 85 01 00 00 00')])
  })

  it('has no sources of any data type', () => {
    const { bridge, sent } = setup(STANDBY)
    bridge.handle(from('00 00 ef 01 ff ff ff ff ff ff 05 01 3b 07 03 04 04 f0 85 05 08 07 04'))
    bridge.handle(from('00 00 ef 01 ff ff ff ff ff ff 05 01 3b 07 03 04 04 f0 85 05 08 07 01'))
    expect(sent.map((m) => m.data)).toEqual([hex('3b 9f f0 85 08 00 00 04 ff'), hex('3b 9f f0 85 08 00 00 01 ff')])
  })

  it('acknowledges a source selection as the converter does', () => {
    const { bridge, sent } = setup(STANDBY)
    const select =
      '3b 9f f0 85 05 00 00 51 6b 04 03 00 1e 00 ff fe 4e 00 6f 00 74 00 20 00 41 00 76 00 61 00 69 00 6c 00 61 00 62 00 6c 00 65 00 01 01 09 04 38 f2 fd 7c 00 82 33 c0'
    bridge.handle({ pgn: PGN.seatalk, src: 0, dst: 204, prio: 7, data: Uint8Array.from(hex(select)) })
    bridge.handle({ pgn: PGN.seatalk, src: 0, dst: 255, prio: 7, data: Uint8Array.from(hex('3b 9f f0 85 07 00 00 01 01 01 51 6b 04')) })
    expect(sent).toEqual([{ pgn: PGN.seatalk, dst: 0, prio: 7, data: hex('3b 9f f0 85 06 00 00 51 6b 04 00 00') }])
  })

  it('answers f0 7d as the EV-1 does', () => {
    const { bridge, sent } = setup(STANDBY)
    bridge.handle(from('00 00 ef 01 ff ff ff ff ff ff 05 01 3b 07 03 04 04 f0 05 7d 06 08 10'))
    bridge.handle(from('00 00 ef 01 ff ff ff ff ff ff 05 01 3b 07 03 04 04 f0 05 7d 06 09 10'))
    expect(sent.map((m) => m.data)).toEqual([hex('3b 9f f0 7d 08 10 00 01 00 00'), hex('3b 9f f0 7d 09 10 00 01 00 00')])
  })
})

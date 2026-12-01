import { describe, expect, it } from 'vitest'
import { Bridge, adjustRadians, type Navigation } from '../src/pilot/bridge.js'
import { type OutMessage, parseLogLine } from '../src/n2k/n2k.js'
import { PGN, PilotMode, decodeAngle, encodeAngle } from '../src/n2k/raymarine.js'
import { SimulatedPilot } from './sim.js'
import { EV1 } from './fixtures.js'

const DEG = Math.PI / 180

const nav: Navigation = {
  headingTrue: () => 100 * DEG,
  headingMagnetic: () => undefined,
  variation: () => 0,
  windAngleApparent: () => -40 * DEG
}

describe('simulated pilot', () => {
  it('engages on the current heading and takes whole-degree adjustments', async () => {
    const p = new SimulatedPilot(nav)
    await p.setState('auto')
    expect(await p.status()).toMatchObject({ state: 'auto', engaged: true })
    await p.adjust(adjustRadians(10))
    await p.adjust(adjustRadians(-1))
    expect((await p.status()).target! / DEG).toBeCloseTo(109)
    await p.disengage()
    expect(await p.status()).toEqual({ state: 'standby', engaged: false, target: null })
  })

  it('holds the apparent wind angle in wind mode', async () => {
    const p = new SimulatedPilot(nav)
    await p.setState('wind')
    // 5° to port: the wind comes 5° further forward on the port side
    await p.adjust(adjustRadians(-5))
    expect((await p.status()).target! / DEG).toBeCloseTo(-35)
  })

  it('holds the true wind angle when set to true wind', async () => {
    const p = new SimulatedPilot({ ...nav, windAngleTrue: () => -55 * DEG }, undefined, 'true')
    await p.setState('wind')
    expect(await p.status()).toMatchObject({ state: 'wind', windReference: 'true' })
    expect((await p.status()).target! / DEG).toBeCloseTo(-55)
  })

  it('refuses adjustments in standby, as a pilot would', async () => {
    await expect(new SimulatedPilot(nav).adjust(DEG)).rejects.toThrow()
  })

  it('lets a head engage, steer and disengage through the bridge', async () => {
    const sent: OutMessage[] = []
    const pilot = new SimulatedPilot(nav)
    const bridge = new Bridge({ send: (m) => sent.push(m), address: () => 204 }, pilot, nav, {
      targetReference: 'true',
      sendSeatalkModeDatagram: false,
      log: () => {},
      error: () => {}
    })
    await bridge.poll()
    bridge.handle(parseLogLine(EV1.cmdAuto)!.frame)
    await new Promise((r) => setTimeout(r, 0))
    await bridge.poll()
    sent.length = 0
    bridge.sendStatus()
    bridge.sendHeading()
    const mode = sent.find((m) => m.pgn === PGN.pilotMode)!
    expect(mode.data[2] | (mode.data[3] << 8)).toBe(PilotMode.auto)
    const locked = sent.find((m) => m.pgn === PGN.lockedHeading)!
    expect(decodeAngle(locked.data[5] | (locked.data[6] << 8))! / DEG).toBeCloseTo(100, 1)
    // +1 from the head
    const v = encodeAngle(101 * DEG)
    bridge.handle({
      pgn: PGN.groupFunction,
      src: 0,
      dst: 204,
      prio: 3,
      data: Uint8Array.from([0x01, 0x50, 0xff, 0x00, 0xf8, 0x03, 0x01, 0x3b, 0x07, 0x03, 0x04, 0x06, v & 0xff, v >> 8])
    })
    await new Promise((r) => setTimeout(r, 0))
    expect((await pilot.status()).target! / DEG).toBeCloseTo(101)
  })
})

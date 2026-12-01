// Replays a Raymarine Axiom (address 0) steering the bridge (address 204):
// test/fixtures/axiom-steer.log, recorded with candump on 27 Nov 2026 while
// the bridge ran a simulated pilot. Only frames between the two and the
// Axiom's alarms are kept, no position or vessel data. The keys pressed:
// Steer to heading, +1, −1, +10, −10, Standby, Steer to wind, +1, −1, +10,
// −10, Standby.

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { Bridge, type Navigation, type Pilot } from '../src/pilot/bridge.js'
import { FastPacketAssembler, parseLogLine, type N2kMessage, type OutMessage } from '../src/n2k/n2k.js'
import { FunctionCode, PGN, PilotMode, decodeGroupFunction } from '../src/n2k/raymarine.js'
import { SimulatedPilot } from './sim.js'

const DEG = Math.PI / 180

function messages(): N2kMessage[] {
  const text = readFileSync(new URL('./fixtures/axiom-steer.log', import.meta.url), 'utf8')
  const fp = new FastPacketAssembler()
  const out: N2kMessage[] = []
  for (const line of text.split('\n')) {
    const p = parseLogLine(line)
    if (!p || p.frame.src !== 0) continue
    const m = fp.push(p.frame)
    if (m) out.push(m)
  }
  return out
}

// What the boat did at the time: heading 140.5° true, variation −3.2°,
// apparent wind 145° on the port side.
const nav: Navigation = {
  headingTrue: () => 140.5 * DEG,
  headingMagnetic: () => undefined,
  variation: () => -3.19 * DEG,
  windAngleApparent: () => -145 * DEG
}

describe('Axiom recording', () => {
  const all = messages()
  const commands = all.filter((m) => m.pgn === PGN.groupFunction && m.data[0] === FunctionCode.command)

  it('holds the twelve key presses, all for the pilot at 204', () => {
    expect(commands).toHaveLength(12)
    expect(commands.every((m) => m.dst === 204)).toBe(true)
    expect(commands.map((m) => decodeGroupFunction(m.data)!.pgn)).toEqual([
      PGN.pilotMode,
      PGN.lockedHeading,
      PGN.lockedHeading,
      PGN.lockedHeading,
      PGN.lockedHeading,
      PGN.pilotMode,
      PGN.pilotMode,
      PGN.windDatum,
      PGN.windDatum,
      PGN.windDatum,
      PGN.windDatum,
      PGN.pilotMode
    ])
  })

  it('sends a heading target true (field 5) and magnetic (field 6)', () => {
    const gf = decodeGroupFunction(commands[1].data)!
    const t = gf.params.get(5)!
    const m = gf.params.get(6)!
    expect((t[0] | (t[1] << 8)) / 10000 / DEG).toBeCloseTo(141.5, 0)
    expect((m[0] | (m[1] << 8)) / 10000 / DEG).toBeCloseTo(144.7, 0)
  })

  it('asks for pilot configuration, some of it unknown to the EV-1 recording', () => {
    const asked = new Set(
      all
        .filter((m) => m.pgn === PGN.groupFunction && m.data[0] === FunctionCode.request)
        .map((m) => decodeGroupFunction(m.data)!)
        .map((gf) => `${gf.params.get(4)![0].toString(16)}:${gf.params.get(5)![0].toString(16)}`)
    )
    expect([...asked].sort()).toEqual(['6c:f', '6c:16', '6c:1a', '6c:23', '6c:26', '6c:27', 'f0:7c'].sort())
  })

  it('drives the pilot through every key', async () => {
    // The Axiom sends absolute targets, counted from what the pilot
    // reported. During the recording the simulated pilot turned + to
    // starboard in wind mode; the bridge now holds the angle the head asks
    // for, as an EV-1 does. So the first wind key is −1 (asks 144° port from
    // 145° port), and the later ones are the difference to what the bridge
    // reports now, not the keys themselves.
    const sim = new SimulatedPilot(nav)
    const calls: string[] = []
    const pilot: Pilot = {
      status: () => sim.status(),
      setState: (s) => (calls.push(`state ${s}`), sim.setState(s)),
      disengage: () => (calls.push('disengage'), sim.disengage()),
      adjust: (r) => (calls.push(`adjust ${Math.floor(r / DEG)}`), sim.adjust(r)),
      tack: (d) => (calls.push(`tack ${d}`), sim.tack(d))
    }
    const sent: OutMessage[] = []
    const bridge = new Bridge({ send: (m) => sent.push(m), address: () => 204 }, pilot, nav, {
      targetReference: 'true',
      sendSeatalkModeDatagram: true,
      log: () => {},
      error: () => {}
    })
    await bridge.poll()
    for (const m of commands) {
      // the bridge reports its target five times a second; between key
      // presses it has done so many times
      bridge.sendHeading(Date.now() + 10000)
      bridge.handle(m)
      await new Promise((r) => setTimeout(r, 0))
      await bridge.poll()
    }
    expect(calls).toEqual([
      'state auto',
      'adjust 1',
      'adjust -1',
      'adjust 10',
      'adjust -10',
      'disengage',
      'state wind',
      'adjust -1',
      'adjust 3',
      'adjust -12',
      'adjust 30',
      'disengage'
    ])
    // every command acknowledged without error
    const acks = sent.filter((m) => m.pgn === PGN.groupFunction)
    expect(acks).toHaveLength(12)
    expect(acks.every((m) => m.data[4] === 0)).toBe(true)
  })
})

// test/fixtures/axiom-track.log, 27 Nov 2026 at anchor with a Go-To active
// on the Axiom: Steer to nav, then Standby, against pypilot. The Axiom
// repeats the command until the pilot reports Track.
describe('Axiom recording: Steer to nav', () => {
  it('sends Track (0x0181), repeated, then Standby; the bridge puts the pilot on the route once', async () => {
    const text = readFileSync(new URL('./fixtures/axiom-track.log', import.meta.url), 'utf8')
    const fp = new FastPacketAssembler()
    const commands: N2kMessage[] = []
    for (const line of text.split('\n')) {
      const p = parseLogLine(line)
      if (!p || p.frame.src !== 0) continue
      const m = fp.push(p.frame)
      if (m && m.pgn === PGN.groupFunction && m.data[0] === FunctionCode.command) commands.push(m)
    }
    const modes = commands.map((m) => {
      const v = decodeGroupFunction(m.data)!.params.get(4)!
      return v[0] | (v[1] << 8)
    })
    expect(modes).toEqual([PilotMode.trackEngaged, PilotMode.trackEngaged, PilotMode.trackEngaged, PilotMode.standby])

    const sim = new SimulatedPilot(nav)
    const calls: string[] = []
    const pilot: Pilot = {
      status: () => sim.status(),
      setState: (s) => (calls.push(`state ${s}`), sim.setState(s)),
      disengage: () => (calls.push('disengage'), sim.disengage()),
      adjust: (r) => sim.adjust(r),
      tack: (d) => sim.tack(d)
    }
    const bridge = new Bridge({ send: () => {}, address: () => 204 }, pilot, nav, {
      targetReference: 'true',
      sendSeatalkModeDatagram: true,
      log: () => {},
      error: () => {}
    })
    await bridge.poll()
    for (const m of commands) {
      bridge.handle(m)
      await new Promise((r) => setTimeout(r, 0))
    }
    // the provider is asked each time; pypilot's adapter does nothing when
    // it is on the route already
    expect(calls).toEqual(['state route', 'state route', 'state route', 'disengage'])
    expect(await sim.status()).toMatchObject({ engaged: false })
  })
})

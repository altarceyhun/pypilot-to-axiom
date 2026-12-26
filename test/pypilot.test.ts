import { afterEach, describe, expect, it } from 'vitest'
import net from 'node:net'
import { ENGAGE_TOLERANCE, PypilotConnection, PypilotPilot, type PypilotOptions } from '../src/pilot/pypilot.js'
import { chooseMode, familyOf } from '../src/pilot/modes.js'
import type { Navigation } from '../src/pilot/bridge.js'

const DEG = Math.PI / 180
const fast = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.min(ms, 5)))

// A pypilot on a local port: it answers watch= with the values, applies
// name=value lines and sends what changed, as pypilot's server does. Like
// pypilot it keeps the heading error when the mode changes while engaged.
function fakePypilot(init: Partial<Record<string, unknown>> = {}) {
  const heading: Record<string, number> = { compass: 140, gps: 150, nav: 160, wind: -40, 'true wind': -50 }
  const v: Record<string, unknown> = {
    'ap.enabled': false,
    'ap.mode': 'compass',
    'ap.modes': ['compass', 'gps', 'wind', 'true wind'],
    'ap.heading': 140,
    'ap.heading_command': 90,
    'ap.tack.state': 'none',
    'ap.tack.direction': 'port',
    'rudder.range': 25,
    ...init
  }
  const writes: string[] = []
  const clients = new Set<net.Socket>()
  const send = (names: string[]) => {
    for (const c of clients) for (const n of names) c.write(`${n}=${JSON.stringify(v[n])}\n`)
  }
  const server = net.createServer((c) => {
    clients.add(c)
    c.on('close', () => clients.delete(c))
    let buf = ''
    c.setEncoding('utf8')
    c.on('data', (d: string) => {
      buf += d
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        const eq = line.indexOf('=')
        const name = line.slice(0, eq)
        const value = JSON.parse(line.slice(eq + 1))
        if (name === 'watch') {
          for (const n of Object.keys(value)) c.write(`${n}=${JSON.stringify(v[n])}\n`)
          continue
        }
        writes.push(`${name}=${typeof value === 'number' ? Math.round(value) : value}`)
        const changed = [name]
        if (name === 'ap.mode' && value !== v['ap.mode']) {
          if (v['ap.enabled']) {
            const error = (v['ap.heading'] as number) - (v['ap.heading_command'] as number)
            v['ap.heading_command'] = heading[value] - error
            changed.push('ap.heading_command')
          }
          v['ap.heading'] = heading[value]
          changed.push('ap.heading')
        }
        v[name] = value
        send(changed)
      }
    })
  })
  return {
    v,
    writes,
    heading,
    send,
    async listen(): Promise<number> {
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
      return (server.address() as net.AddressInfo).port
    },
    close() {
      for (const c of clients) c.destroy()
      server.close()
    }
  }
}

const nav = (o: Partial<Navigation> = {}): Navigation => ({
  headingTrue: () => undefined,
  headingMagnetic: () => 140 * DEG,
  variation: () => 0,
  windAngleApparent: () => -40 * DEG,
  windAngleTrue: () => -50 * DEG,
  ...o
})

let cleanup: (() => void)[] = []
afterEach(() => {
  cleanup.forEach((f) => f())
  cleanup = []
})

async function setup(init: Partial<Record<string, unknown>> = {}, opts: PypilotOptions = {}) {
  const f = fakePypilot(init)
  const port = await f.listen()
  const conn = new PypilotConnection('127.0.0.1', port, () => {}, 20)
  conn.start()
  cleanup.push(() => conn.stop(), () => f.close())
  const p = new PypilotPilot(conn, { nav: nav(), sleep: fast, ...opts })
  for (let i = 0; i < 100 && !conn.connected; i++) await new Promise((r) => setTimeout(r, 5))
  return { f, conn, p }
}

const until = async (test: () => boolean) => {
  for (let i = 0; i < 100 && !test(); i++) await new Promise((r) => setTimeout(r, 5))
}
// pypilot gets the lines a moment later
const wrote = (f: { writes: string[] }, n: number) => until(() => f.writes.length >= n)

describe('pypilot connection', () => {
  it('reads the watched values; status standby while disengaged', async () => {
    const { p } = await setup()
    expect(await p.status()).toEqual({ state: 'standby', engaged: false, target: null, driveFault: '' })
    expect(p.rudderRange()! / DEG).toBeCloseTo(25)
  })

  it('off-line without pypilot, back on line when it answers', async () => {
    const conn = new PypilotConnection('127.0.0.1', 1, () => {}, 20)
    const logs: string[] = []
    const p = new PypilotPilot(conn, { log: (m) => logs.push(m) })
    conn.start()
    cleanup.push(() => conn.stop())
    expect(await p.status()).toBeUndefined()
    await expect(p.setState('auto')).rejects.toThrow(/not connected/)
    expect(logs).toEqual(['pypilot off-line'])
  })

  it('a value is fresh only for a while, and only a number', async () => {
    const { f, conn } = await setup({ 'rudder.angle': 4, 'imu.heading_lowpass': 70 })
    await until(() => conn.fresh('rudder.angle', 2000) !== undefined)
    expect(conn.fresh('rudder.angle', 2000)).toBe(4)
    await new Promise((res) => setTimeout(res, 30))
    expect(conn.fresh('rudder.angle', 10)).toBeUndefined()
    // pypilot without a rudder sensor
    f.v['rudder.angle'] = false
    f.send(['rudder.angle'])
    await until(() => conn.values.get('rudder.angle') === false)
    expect(conn.fresh('rudder.angle', 2000)).toBeUndefined()
  })

  it('goes off-line when pypilot goes away', async () => {
    const { f, p } = await setup()
    f.close()
    await until(() => false)
    expect(await p.status()).toBeUndefined()
  })
})

describe('engaging', () => {
  it('Auto from standby: mode, current heading as target, then enabled', async () => {
    const { f, p } = await setup({ 'ap.mode': 'wind', 'ap.heading': -40 })
    await p.setState('auto')
    expect(f.writes).toEqual(['ap.mode=compass', 'ap.heading_command=140', 'ap.enabled=true'])
    expect(await p.status()).toMatchObject({ state: 'auto', engaged: true, mode: 'compass', targetReference: 'magnetic' })
    expect((await p.status())!.target! / DEG).toBeCloseTo(140)
  })

  it('wind while engaged: only the mode changes, pypilot keeps the heading error', async () => {
    const { f, p } = await setup({ 'ap.enabled': true, 'ap.heading_command': 138 })
    await p.setState('wind')
    expect(f.writes).toEqual(['ap.mode=wind'])
    await until(() => f.v['ap.heading_command'] === -42)
    await until(() => false)
    const s = await p.status()
    expect(s).toMatchObject({ state: 'wind', engaged: true, windReference: 'apparent' })
    expect(s!.target! / DEG).toBeCloseTo(-42)
  })

  it('true wind by the setting', async () => {
    const { f, p } = await setup({}, { windMode: 'true', nav: nav() })
    await p.setState('wind')
    expect(f.writes[0]).toBe('ap.mode=true wind')
    expect(await p.status()).toMatchObject({ windReference: 'true' })
  })

  it('Track only when pypilot offers nav', async () => {
    const { f, p } = await setup()
    await expect(p.setState('route')).rejects.toThrow(/no route/)
    ;(f.v['ap.modes'] as string[]).push('nav')
    f.send(['ap.modes'])
    await until(() => false)
    await p.setState('route')
    expect(f.writes[0]).toBe('ap.mode=nav')
    expect(await p.status()).toMatchObject({ state: 'route', targetReference: 'true' })
  })

  it('back to standby when the target taken is far from what the boat measures', async () => {
    const { f, p } = await setup({}, { nav: nav({ headingMagnetic: () => 140 * DEG + ENGAGE_TOLERANCE + 10 * DEG }) })
    await expect(p.setState('auto')).rejects.toThrow(/back to standby/)
    await wrote(f, 4)
    expect(f.writes.at(-1)).toBe('ap.enabled=false')
  })

  it('near a waypoint: gps on the course steered, on the heading when the target has swung away', async () => {
    for (const [target, writes] of [[157, ['ap.mode=gps']], [100, ['ap.mode=gps', 'ap.heading_command=150']]] as const) {
      const { f, p } = await setup({ 'ap.enabled': true, 'ap.mode': 'nav', 'ap.modes': ['compass', 'gps', 'nav'], 'ap.heading': 160, 'ap.heading_command': target })
      const beat = setInterval(() => f.send(['ap.heading']), 20)
      await p.holdCourse()
      await until(() => f.writes.length >= writes.length)
      clearInterval(beat)
      expect(f.writes).toEqual(writes)
    }
  })

  it('setMode toggles gps and compass', async () => {
    const { f, p } = await setup({ 'ap.enabled': true, 'ap.heading_command': 140 })
    await p.setMode('gps')
    await p.setMode('compass')
    expect(f.writes).toEqual(['ap.mode=gps', 'ap.mode=compass'])
    await expect(p.setMode('dodge')).rejects.toThrow(/no mode dodge/)
  })

  it('tells a mode someone chose from one pypilot fell back to', async () => {
    const chosen = async (init: Partial<Record<string, unknown>>) => {
      const { p } = await setup({ 'ap.enabled': true, 'ap.mode': 'gps', ...init })
      return (await p.status())?.chosen
    }
    expect(await chosen({ 'ap.preferred_mode': 'gps', 'ap.gps_and_nav_modes': true })).toBe(true)
    expect(await chosen({ 'ap.preferred_mode': 'nav', 'ap.gps_and_nav_modes': true })).toBe(false)
    // pypilot then changes the preferred mode from nav to gps by itself
    expect(await chosen({ 'ap.preferred_mode': 'gps', 'ap.gps_and_nav_modes': false })).toBe(false)
    // a pypilot without these values
    expect(await chosen({})).toBe(false)
  })

  it('route lost: back to compass, engaged', async () => {
    const { f, p } = await setup({ 'ap.enabled': true, 'ap.mode': 'gps', 'ap.heading': 150, 'ap.heading_command': 150 })
    await p.routeLost()
    expect(f.writes).toEqual(['ap.mode=compass'])
  })

  // 19 Dec 2026, under way: the hold came in a turn back to a waypoint
  // passed, and pypilot's carried-over error left the target 30° further on.
  it('route lost in a turn: holds the heading now, not the old error', async () => {
    const { f, p } = await setup({ 'ap.enabled': true, 'ap.mode': 'nav', 'ap.heading': 160, 'ap.heading_command': 190 })
    const t = setInterval(() => f.send(['ap.heading']), 15)
    await p.routeLost()
    await until(() => f.writes.length > 1)
    clearInterval(t)
    expect(f.writes).toEqual(['ap.mode=compass', 'ap.heading_command=140'])
  })

  it('route lost: a key pressed meanwhile, or compass already, keeps its target', async () => {
    const { f, p } = await setup({ 'ap.enabled': true, 'ap.mode': 'nav', 'ap.heading': 160, 'ap.heading_command': 190 })
    const done = p.routeLost()
    await until(() => f.writes.length > 0)
    f.send(['ap.heading'])
    await until(() => false)
    f.v['ap.heading_command'] = 200
    f.send(['ap.heading_command', 'ap.heading'])
    await done
    expect(f.writes).toEqual(['ap.mode=compass'])
    const b = await setup({ 'ap.enabled': true, 'ap.mode': 'compass', 'ap.heading': 140, 'ap.heading_command': 170 })
    await b.p.routeLost()
    expect(b.f.writes).toEqual([])
  })
})

describe('keys', () => {
  it('adjust: + to starboard in compass, sign turned round in wind; whole degrees', async () => {
    const { f, p } = await setup({ 'ap.enabled': true, 'ap.heading_command': 140 })
    await p.adjust(10.5 * DEG)
    await p.adjust(-0.5 * DEG)
    expect(f.writes).toEqual(['ap.heading_command=150', 'ap.heading_command=149'])
    f.v['ap.mode'] = 'wind'
    f.v['ap.heading_command'] = -40
    f.send(['ap.mode', 'ap.heading_command'])
    await until(() => false)
    await p.adjust(1.5 * DEG)
    expect(f.writes.at(-1)).toBe('ap.heading_command=-41')
  })

  it('no adjustment in standby (it would be a dodge) nor on the route', async () => {
    const { p } = await setup()
    await expect(p.adjust(1.5 * DEG)).rejects.toThrow(/not engaged/)
    const r = await setup({ 'ap.enabled': true, 'ap.mode': 'nav' })
    await expect(r.p.adjust(1.5 * DEG)).rejects.toThrow(/route/)
  })

  it('tack: the side, then begin', async () => {
    const { f, p } = await setup({ 'ap.enabled': true, 'ap.mode': 'wind' })
    await p.tack('starboard')
    await wrote(f, 2)
    expect(f.writes).toEqual(['ap.tack.direction=starboard', 'ap.tack.state=begin'])
  })

  it('standby', async () => {
    const { f, p } = await setup({ 'ap.enabled': true })
    await p.disengage()
    await wrote(f, 1)
    expect(f.writes).toEqual(['ap.enabled=false'])
  })
})

describe('mode names', () => {
  it('knows the pypilot modes', () => {
    expect(['compass', 'gps', 'nav', 'wind', 'true wind', 'x'].map(familyOf)).toEqual(['auto', 'auto', 'route', 'wind', 'wind', undefined])
    const modes = ['compass', 'gps', 'wind', 'true wind']
    expect(chooseMode({ family: 'auto', headingMode: 'keep' }, modes, 'gps')).toBe('gps')
    expect(chooseMode({ family: 'auto', headingMode: 'keep' }, modes, 'nav')).toBe('compass')
    expect(chooseMode({ family: 'wind', windMode: 'keep' }, modes, 'true wind')).toBe('true wind')
    expect(chooseMode({ family: 'route' }, modes, null)).toBe('nav')
  })
})

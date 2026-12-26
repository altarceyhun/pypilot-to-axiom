// Talks to pypilot directly, over its own TCP protocol (port 23322): a line
// `watch={"ap.enabled":true,…}` asks for values, pypilot answers with lines
// `ap.enabled=false`, `ap.mode="compass"`, … whenever they change, and a line
// `name=<json>` sets a value. No Signal K autopilot plugin or access token is
// needed in between.

import net from 'node:net'
import type { Navigation, Pilot, PilotStatus } from './bridge.js'
import { chooseMode, familyOf, isTrueWind } from './modes.js'

const DEG = Math.PI / 180

export type HeadingMode = 'compass' | 'gps' | 'keep'
export type WindMode = 'apparent' | 'true' | 'keep'

// The values the plugin follows; a number is pypilot's watch period in
// seconds, for values that change all the time.
export const WATCH: Record<string, true | number> = {
  'ap.enabled': true,
  'ap.mode': true,
  'ap.modes': true,
  // the mode someone chose; ap.mode is what pypilot makes of it
  'ap.preferred_mode': true,
  'ap.gps_and_nav_modes': true,
  'ap.heading': 0.5,
  'ap.heading_command': true,
  // the boat's own data, from pypilot's sensors (boat.ts)
  'imu.heading_lowpass': 0.1,
  'imu.pitch': 0.1,
  'imu.roll': 0.1,
  'rudder.angle': 0.1,
  'ap.tack.state': true,
  'rudder.range': true,
  // drive faults, for Pilot Drive Stopped
  'servo.flags': true,
  // for the Axiom's pilot set-up page
  'ap.tack.angle': true
}

// One connection to pypilot, opened again whenever it drops.
export class PypilotConnection {
  readonly values = new Map<string, unknown>()
  // how many updates of each value came in, to wait for a fresh one
  private readonly counts = new Map<string, number>()
  // when each value last came in
  private readonly times = new Map<string, number>()
  private socket: net.Socket | undefined
  private timer: NodeJS.Timeout | undefined
  private buffer = ''
  private stopped = true
  private open = false

  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly log: (msg: string) => void = () => {},
    private readonly reconnectMs = 3000
  ) {}

  start(): void {
    this.stopped = false
    this.connect()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    this.socket?.destroy()
    this.socket = undefined
    this.open = false
    this.values.clear()
  }

  // connected, and pypilot has sent the values asked for
  get connected(): boolean {
    return this.open && this.values.has('ap.enabled')
  }

  updates(name: string): number {
    return this.counts.get(name) ?? 0
  }

  // a number that came in at most so many ms ago
  fresh(name: string, maxAgeMs: number): number | undefined {
    const v = this.values.get(name)
    if (typeof v !== 'number' || !Number.isFinite(v)) return undefined
    return Date.now() - (this.times.get(name) ?? -Infinity) <= maxAgeMs ? v : undefined
  }

  set(name: string, value: unknown): void {
    if (!this.open || !this.socket) throw new Error(`pypilot not connected (${this.host}:${this.port})`)
    this.socket.write(`${name}=${JSON.stringify(value)}\n`)
  }

  private connect(): void {
    if (this.stopped) return
    const s = net.createConnection({ host: this.host, port: this.port })
    this.socket = s
    s.setEncoding('utf8')
    s.on('connect', () => {
      this.open = true
      this.buffer = ''
      this.log(`pypilot connected (${this.host}:${this.port})`)
      s.write(`watch=${JSON.stringify(WATCH)}\n`)
    })
    s.on('data', (chunk: string) => this.data(chunk))
    s.on('error', () => {})
    s.on('close', () => {
      if (this.socket !== s) return
      if (this.open) this.log(`pypilot connection lost (${this.host}:${this.port})`)
      this.open = false
      this.values.clear()
      this.socket = undefined
      if (!this.stopped) this.timer = setTimeout(() => this.connect(), this.reconnectMs)
    })
  }

  private data(chunk: string): void {
    this.buffer += chunk
    let i: number
    while ((i = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, i).trim()
      this.buffer = this.buffer.slice(i + 1)
      const eq = line.indexOf('=')
      if (eq <= 0) continue
      const name = line.slice(0, eq)
      const text = line.slice(eq + 1)
      this.counts.set(name, (this.counts.get(name) ?? 0) + 1)
      this.times.set(name, Date.now())
      try {
        this.values.set(name, JSON.parse(text))
      } catch {
        this.values.set(name, text)
      }
    }
  }
}

export interface PypilotOptions {
  // live data to check the new target against after engaging
  nav?: Navigation
  headingMode?: HeadingMode
  windMode?: WindMode
  sleep?: (ms: number) => Promise<void>
  log?: (msg: string) => void
}

// Largest difference between the target pypilot takes on engaging and what
// the boat measures, before the plugin calls it wrong and puts the pilot
// back in standby.
export const ENGAGE_TOLERANCE = 25 * DEG

// servo.flags that stop the drive. Rudder and pin limits are left out: the
// rudder reaches them in a hard turn.
const DRIVE_FAULTS = ['OVERTEMP_FAULT', 'OVERCURRENT_FAULT', 'BADVOLTAGE_FAULT', 'PORT_OVERCURRENT_FAULT', 'STARBOARD_OVERCURRENT_FAULT', 'DRIVER_TIMEOUT']

export function driveFault(flags: unknown): string {
  if (typeof flags !== 'string') return ''
  return flags
    .split(/\s+/)
    .filter((f) => DRIVE_FAULTS.includes(f))
    .join(' ')
}

const angleDiff = (a: number, b: number): number => {
  const twoPi = 2 * Math.PI
  let d = (((a - b) % twoPi) + twoPi) % twoPi
  if (d > Math.PI) d -= twoPi
  return Math.abs(d)
}

export class PypilotPilot implements Pilot {
  private readonly sleep: (ms: number) => Promise<void>
  private readonly log: (msg: string) => void
  // mode being engaged: until its target settles the head is shown none
  private settling: string | undefined
  private offline = false

  constructor(
    private readonly conn: PypilotConnection,
    private readonly opts: PypilotOptions = {}
  ) {
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
    this.log = opts.log ?? (() => {})
  }

  private v(name: string): unknown {
    return this.conn.values.get(name)
  }
  private num(name: string): number | undefined {
    const x = this.v(name)
    return typeof x === 'number' && Number.isFinite(x) ? x : undefined
  }
  private get enabled(): boolean {
    return this.v('ap.enabled') === true
  }
  private get mode(): string | null {
    const m = this.v('ap.mode')
    return typeof m === 'string' ? m : null
  }
  private get modes(): string[] {
    const m = this.v('ap.modes')
    return Array.isArray(m) ? m.filter((x): x is string => typeof x === 'string') : []
  }

  // The mode is the one someone chose. With gps_and_nav_modes off pypilot
  // itself changes the choice from nav to gps, so there it says nothing.
  private get chosen(): boolean {
    return this.mode !== null && this.v('ap.preferred_mode') === this.mode && this.v('ap.gps_and_nav_modes') !== false
  }

  // A pypilot setting for the Axiom's set-up page, in pypilot's units.
  setting(name: string): number | undefined {
    return this.num(name)
  }

  set(name: string, value: number): void {
    this.conn.set(name, value)
  }

  // pypilot's rudder.range: how far the rudder goes each way, radians
  rudderRange(): number | undefined {
    const r = this.num('rudder.range')
    return r === undefined ? undefined : r * DEG
  }

  async status(): Promise<PilotStatus | undefined> {
    if (!this.conn.connected) {
      if (!this.offline) this.log('pypilot off-line')
      this.offline = true
      return undefined
    }
    if (this.offline) this.log('pypilot on line')
    this.offline = false
    const fault = driveFault(this.v('servo.flags'))
    if (!this.enabled) return { state: 'standby', engaged: false, target: null, driveFault: fault }
    const mode = this.mode
    const family = familyOf(mode) ?? 'auto'
    const command = this.num('ap.heading_command')
    const heading = this.num('ap.heading')
    const tack = this.v('ap.tack.state')
    return {
      // gps holds the course over ground; Raymarine has no such mode
      state: mode === 'gps' ? 'gps' : family,
      engaged: true,
      // a mode just engaged shows its target once it has settled
      target: (this.settling !== undefined && this.settling === mode) || command === undefined ? null : command * DEG,
      targetReference: mode === 'compass' ? 'magnetic' : 'true',
      mode,
      chosen: this.chosen,
      // pypilot's heading in the mode's own reference, as the target
      heading: heading === undefined ? undefined : heading * DEG,
      tacking: typeof tack === 'string' && tack !== 'none',
      driveFault: fault,
      ...(family === 'wind' ? { windReference: isTrueWind(mode) ? 'true' : 'apparent' } : {})
    }
  }

  private requireConnection(): void {
    if (!this.conn.connected) throw new Error('pypilot not connected: not engaged')
  }

  async setState(state: string): Promise<void> {
    this.requireConnection()
    if (state !== 'auto' && state !== 'wind' && state !== 'route') throw new Error(`state ${state} has no pypilot mode`)
    // pypilot offers nav only while it has a route to follow (a Go-To on
    // the plotter, through Signal K)
    if (state === 'route' && !this.modes.includes('nav')) {
      throw new Error('pypilot has no route to follow (no nav mode): start a Go-To first')
    }
    const mode = chooseMode({ family: state, headingMode: this.opts.headingMode, windMode: this.opts.windMode }, this.modes, this.mode)
    return this.engageIn(mode)
  }

  // Engage in one of pypilot's own modes (the Track key: gps or compass
  // when there is no destination).
  async setMode(mode: string): Promise<void> {
    this.requireConnection()
    return this.engageIn(mode)
  }

  private async waitFor(test: () => boolean, tries: number, ms = 100): Promise<boolean> {
    for (let i = 0; i < tries && !test(); i++) await this.sleep(ms)
    return test()
  }

  // Engaged already: only the mode changes. pypilot keeps the heading error
  // itself when the mode changes (autopilot.py, compute_heading_error), so
  // the boat holds its course without going through standby.
  // From standby: the mode first, then the current heading of that mode as
  // the target (else pypilot resumes an old heading command), then engage,
  // and the target checked against what the boat measures.
  private async engageIn(mode: string): Promise<void> {
    const offered = this.modes
    if (offered.length > 0 && !offered.includes(mode)) {
      throw new Error(`pypilot offers no mode ${mode} (only ${offered.join(', ')}): not engaged`)
    }
    if (this.enabled && this.mode === mode) return
    if (this.mode !== mode) {
      this.conn.set('ap.mode', mode)
      if (!(await this.waitFor(() => this.mode === mode, 20))) {
        throw new Error(`pypilot did not take mode ${mode} (still ${this.mode})`)
      }
    }
    if (this.enabled) {
      this.log(`pypilot: mode ${mode}`)
      return
    }
    // a fresh update of pypilot's heading, in the new mode
    const seen = this.conn.updates('ap.heading')
    await this.waitFor(() => this.conn.updates('ap.heading') > seen, 20)
    this.settling = mode
    try {
      const heading = this.num('ap.heading')
      if (heading !== undefined) {
        this.conn.set('ap.heading_command', heading)
        await this.waitFor(() => Math.abs((this.num('ap.heading_command') ?? NaN) - heading) < 0.5, 20)
      }
      this.conn.set('ap.enabled', true)
      if (!(await this.waitFor(() => this.enabled, 20))) throw new Error('pypilot did not engage')
      await this.settled()
      const measured = this.measured(mode)
      const target = this.num('ap.heading_command')
      if (measured !== undefined && target !== undefined && angleDiff(target * DEG, measured) > ENGAGE_TOLERANCE) {
        this.conn.set('ap.enabled', false)
        throw new Error(`pypilot took target ${target.toFixed(0)}° in ${mode}, boat measures ${(measured / DEG).toFixed(0)}°: back to standby`)
      }
      this.log(`pypilot: engaged in ${mode}, target ${target === undefined ? '-' : target.toFixed(1) + '°'}`)
    } finally {
      this.settling = undefined
    }
  }

  // Wait until the target stops moving: two readings within half a degree,
  // or two seconds.
  private async settled(): Promise<void> {
    let last = this.num('ap.heading_command')
    for (let i = 0; i < 8; i++) {
      await this.sleep(250)
      const next = this.num('ap.heading_command')
      const same = next === last || (next !== undefined && last !== undefined && Math.abs(next - last) < 0.5)
      last = next
      if (same) break
    }
  }

  // gps holds the course over ground, which at anchor means nothing: it is
  // not checked, nor is nav.
  private measured(mode: string): number | undefined {
    const nav = this.opts.nav
    if (!nav) return undefined
    const family = familyOf(mode)
    if (family === 'wind') return isTrueWind(mode) ? nav.windAngleTrue?.() : nav.windAngleApparent()
    if (mode === 'compass') {
      const m = nav.headingMagnetic()
      if (m !== undefined) return m
      const t = nav.headingTrue?.()
      return t === undefined ? undefined : t - (nav.variation() ?? 0)
    }
    return undefined
  }

  async disengage(): Promise<void> {
    this.conn.set('ap.enabled', false)
  }

  // Hold the current heading in the mode the Auto key takes. pypilot leaves
  // nav for gps on its own when the route goes, so keep counts as coming from
  // nav: compass. pypilot also keeps the heading error (up to 30°) when the
  // mode changes, so in a turn it would go on turning: the target is set to
  // the heading, unless someone chose another one or another mode meanwhile.
  async routeLost(): Promise<void> {
    await this.hold(chooseMode({ family: 'auto', headingMode: this.opts.headingMode }, this.modes, 'nav'), 0)
  }

  // Near a waypoint: gps mode, on the course steered on the leg. Only a
  // target well off the course (the bearing has swung already) is given up.
  async holdCourse(): Promise<void> {
    if (this.mode === 'nav') await this.hold('gps', 10)
  }

  routeOffered(): boolean {
    return this.modes.includes('nav')
  }

  private async hold(mode: string, tolerance: number): Promise<void> {
    if (!this.enabled || this.mode === mode) return
    await this.engageIn(mode)
    // the first heading after the change may still be the old mode's
    if (!(await this.freshHeading())) return
    const carried = this.num('ap.heading_command')
    if (!(await this.freshHeading())) return
    const heading = this.num('ap.heading')
    if (heading === undefined || !this.enabled || this.mode !== mode) return
    if (this.num('ap.heading_command') !== carried) return
    if (carried !== undefined && angleDiff(carried * DEG, heading * DEG) <= tolerance * DEG) return
    this.conn.set('ap.heading_command', heading)
    this.log(`pypilot: holding ${heading.toFixed(1)}°`)
  }

  private freshHeading(): Promise<boolean> {
    const seen = this.conn.updates('ap.heading')
    return this.waitFor(() => this.conn.updates('ap.heading') > seen, 20)
  }

  // The bridge means "+ turns to starboard" and asks for whole degrees as
  // n + 0.5. In wind mode pypilot's heading command is the wind angle,
  // which gets smaller to starboard, so the sign turns round there. Never
  // while disengaged, nor on the route, where pypilot computes the course.
  async adjust(radians: number): Promise<void> {
    if (!this.enabled) throw new Error('pypilot not engaged: no adjustment')
    const family = familyOf(this.mode)
    if (family === 'route') throw new Error('pypilot on the route steers the course itself: no adjustment')
    const command = this.num('ap.heading_command')
    if (command === undefined) throw new Error('pypilot has no heading command to adjust')
    const degrees = Math.floor(radians / DEG + 1e-9)
    let next = command + (family === 'wind' ? -degrees : degrees)
    if (family === 'wind') next = ((((next + 180) % 360) + 360) % 360) - 180
    else next = ((next % 360) + 360) % 360
    this.conn.set('ap.heading_command', next)
    // a quick second key press counts from the new command
    await this.waitFor(() => this.num('ap.heading_command') !== command, 10, 50)
  }

  // pypilot's tack is two steps: the side, then begin.
  async tack(direction: 'port' | 'starboard'): Promise<void> {
    if (!this.enabled) throw new Error('pypilot not engaged: no tack')
    this.conn.set('ap.tack.direction', direction)
    this.conn.set('ap.tack.state', 'begin')
  }
}

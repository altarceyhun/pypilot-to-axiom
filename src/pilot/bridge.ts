// The bridge itself: tells a Raymarine control head what the pilot is doing,
// and turns the head's commands into pilot calls (pypilot). It knows nothing of
// the bus or of HTTP; both come in through the interfaces below, so the whole
// logic runs in tests against recorded frames.

import type { N2kMessage, OutMessage } from '../n2k/n2k.js'
import {
  PGN,
  PilotMode,
  SubMode,
  FunctionCode,
  PgnErrorCode,
  acknowledgeMessage,
  decodeAngle,
  decodeGroupFunction,
  deviceIdentificationMessage,
  windDatumMessage,
  headingTrackControlMessage,
  SteeringMode,
  isRaymarine,
  lockedHeadingMessage,
  pilotConfigurationReply,
  pilotHeadingMessage,
  pilotModeMessage,
  seatalkModeDatagram,
  u16,
  type GroupFunction
} from '../n2k/raymarine.js'

export interface Bus {
  send(msg: OutMessage): void
  // our own address once the claim is done, else undefined
  address(): number | undefined
}

// What the pilot reports.
export interface PilotStatus {
  state: string | null
  engaged: boolean
  // radians; for a heading, true or magnetic as the provider reports it
  target: number | null
  // how this target is referenced, when the provider says so per mode
  // (pypilot: compass magnetic, gps true); else the configured one
  targetReference?: 'true' | 'magnetic'
  // in wind mode: the angle held is apparent (default) or true
  windReference?: 'apparent' | 'true'
  // the provider's own mode name when it reports modes (pypilot: compass,
  // gps, nav, wind, true wind)
  mode?: string | null
}

export interface Pilot {
  status(): Promise<PilotStatus | undefined>
  setState(state: string): Promise<void>
  disengage(): Promise<void>
  adjust(radians: number): Promise<void>
  tack(direction: 'port' | 'starboard'): Promise<void>
  // The destination it steered to is gone (Stop goto on the plotter): hold
  // the current heading instead. A pilot without it is left to itself.
  routeLost?(): Promise<void>
  // Engage in one of the provider's own modes (pypilot gps or compass).
  setMode?(mode: string): Promise<void>
}

// Live boat data, read from the Signal K data model.
export interface Navigation {
  headingTrue(): number | undefined
  headingMagnetic(): number | undefined
  variation(): number | undefined
  windAngleApparent(): number | undefined
  // true wind angle, signed like the apparent one
  windAngleTrue?(): number | undefined
  // whether the Course API has a destination; undefined when not known
  hasDestination?(): boolean | undefined
  // steering.rudderAngle, radians, + to starboard
  rudderAngle?(): number | undefined
}

export interface BridgeOptions {
  // how the pilot reports a heading target, when it does not say per mode
  targetReference: 'true' | 'magnetic'
  sendSeatalkModeDatagram: boolean
  // SEATALK_PILOT_HULL_TYPE reported to the head; a sailing hull gets Wind
  hullType?: number
  // send 127237 Heading/Track Control once a second, with this rudder limit
  // (rad); undefined: not sent
  rudderLimit?: () => number | undefined
  // a pilot on the route that loses its destination: hold the current
  // heading (default), or leave it to the pilot
  routeLost?: 'heading' | 'off'
  log: (msg: string) => void
  error: (msg: string) => void
}

const HEADING_STATES = new Set(['auto', 'noDrift', 'route'])

const DEG = Math.PI / 180

export function wrapPi(rad: number): number {
  const twoPi = 2 * Math.PI
  let r = ((rad % twoPi) + twoPi) % twoPi
  if (r > Math.PI) r -= twoPi
  return r
}

// Pilot state → Raymarine pilot mode word.
export function modeFor(status: PilotStatus | undefined): number {
  if (!status || !status.engaged) return PilotMode.standby
  switch (status.state) {
    case 'wind':
      return PilotMode.wind
    case 'route':
      return PilotMode.trackEngaged
    case 'auto':
    case 'noDrift':
      return PilotMode.auto
    default:
      return status.engaged ? PilotMode.auto : PilotMode.standby
  }
}

// The pilot floors the degrees it is given, so a whole
// number of degrees goes out as n + 0.5: +3 → 3.5 → 3, −3 → −2.5 → −3.
export function adjustRadians(wholeDegrees: number): number {
  return (wholeDegrees + 0.5) * DEG
}

export class Bridge {
  private status: PilotStatus | undefined
  private reportedTargetMagnetic: number | undefined
  private reportedTargetWind: number | undefined
  private commanded: { kind: 'heading' | 'wind'; value: number; until: number } | undefined
  private timers: NodeJS.Timeout[] = []
  private polling = false
  private queue: Promise<void> = Promise.resolve()
  // actions queued or running; the route watch waits for them
  private pending = 0
  // the pilot was seen engaged on the route, with a destination
  private onRoute = false
  private routeMissing = 0

  constructor(
    private readonly bus: Bus,
    private readonly pilot: Pilot,
    private readonly nav: Navigation,
    private readonly opts: BridgeOptions
  ) {}

  start(): void {
    this.timers.push(setInterval(() => void this.poll(), 1000))
    this.timers.push(setInterval(() => this.sendStatus(), 1000))
    this.timers.push(setInterval(() => this.sendHeading(), 200))
    this.timers.push(setInterval(() => this.send(deviceIdentificationMessage()), 10000))
    if (this.opts.rudderLimit !== undefined) this.timers.push(setInterval(() => this.sendHeadingTrackControl(), 1000))
    void this.poll()
  }

  stop(): void {
    this.timers.forEach((t) => clearInterval(t))
    this.timers = []
  }

  currentStatus(): PilotStatus | undefined {
    return this.status
  }

  async poll(): Promise<void> {
    if (this.polling) return
    this.polling = true
    try {
      this.status = await this.pilot.status()
    } catch (e) {
      this.status = undefined
      this.opts.error(`pypilot status: ${String(e)}`)
    } finally {
      this.polling = false
    }
    this.watchRoute()
  }

  // Stop goto on the plotter takes the destination away under a pilot on
  // the route. pypilot then keeps steering the last bearing and after a few
  // seconds drops into gps on an old course on its own (seen at anchor on
  // 27 Nov 2026: 72° with the boat heading 134°). Two polls in a row with no
  // destination, or engaged in another mode the bridge did not ask for, and
  // the pilot is told to hold the current heading, as a Raymarine pilot does
  // when it loses its nav data.
  private watchRoute(): void {
    const s = this.status
    if (this.pending > 0) return
    if (!s || !s.engaged) {
      this.onRoute = false
      this.routeMissing = 0
      return
    }
    const destination = this.nav.hasDestination?.()
    if (s.state === 'route' && destination !== false) {
      this.onRoute = true
      this.routeMissing = 0
      return
    }
    if (!this.onRoute) return
    if (++this.routeMissing < 2) return
    this.onRoute = false
    this.routeMissing = 0
    const why = s.state === 'route' ? 'destination gone' : `pilot left the route for ${s.state}`
    if (!this.pilot.routeLost || this.opts.routeLost === 'off') {
      this.opts.log(`route lost (${why}): left to the pilot`)
      return
    }
    this.run(`route lost (${why}): holding the current heading`, () => this.pilot.routeLost!())
  }

  private send(msg: OutMessage): void {
    if (this.bus.address() === undefined) return
    this.bus.send(msg)
  }

  sendStatus(): void {
    const mode = modeFor(this.status)
    this.send(pilotModeMessage(mode))
    if (this.opts.sendSeatalkModeDatagram) {
      this.send(seatalkModeDatagram(mode !== PilotMode.standby))
    }
  }

  // The steering state as a course computer reports it in 127237; its
  // rudder limit may be what the Axiom scales its rudder bar by.
  sendHeadingTrackControl(): void {
    const s = this.status
    const mode = modeFor(s)
    const steeringMode =
      mode === PilotMode.standby
        ? SteeringMode.mainSteering
        : mode === PilotMode.trackEngaged
          ? SteeringMode.trackControl
          : SteeringMode.headingControl
    this.send(
      headingTrackControlMessage({
        steeringMode,
        headingToSteer: this.targetMagnetic(),
        vesselHeading: this.headingMagnetic(),
        rudderLimit: this.opts.rudderLimit?.()
      })
    )
  }

  // Target as the head should see it: magnetic, like the EV-1 reports it.
  targetMagnetic(): number | undefined {
    const s = this.status
    if (!s || !s.engaged || s.target === null || !HEADING_STATES.has(s.state ?? '')) return undefined
    if ((s.targetReference ?? this.opts.targetReference) === 'magnetic') return s.target
    return s.target - (this.nav.variation() ?? 0)
  }

  headingMagnetic(): number | undefined {
    const m = this.nav.headingMagnetic()
    if (m !== undefined) return m
    const t = this.nav.headingTrue()
    return t === undefined ? undefined : t - (this.nav.variation() ?? 0)
  }

  // The wind angle the pilot steers by, apparent or true, as the head is
  // told it next to the angle held.
  windAngle(): number | undefined {
    return this.status?.windReference === 'true' ? this.nav.windAngleTrue?.() : this.nav.windAngleApparent()
  }

  // Signed wind angle the pilot holds, as the pilot reports it.
  targetWind(): number | undefined {
    const s = this.status
    if (!s || !s.engaged || s.state !== 'wind' || s.target === null) return undefined
    return s.target
  }

  // Until the pilot reports the new target (polled once a second, the
  // pilot takes a moment too), keep showing what the head asked for.
  private held(kind: 'heading' | 'wind', now: number): number | undefined {
    const c = this.commanded
    return c && c.kind === kind && now < c.until ? c.value : undefined
  }

  sendHeading(now = Date.now()): void {
    this.send(pilotHeadingMessage(this.headingMagnetic()))
    const target = this.held('heading', now) ?? this.targetMagnetic()
    if (target !== undefined) {
      this.reportedTargetMagnetic = target
      this.send(lockedHeadingMessage(target))
    }
    const wind = this.held('wind', now) ?? this.targetWind()
    if (wind !== undefined) {
      this.reportedTargetWind = wind
      this.send(windDatumMessage(wind, this.windAngle()))
    }
  }

  // Entry point for every reassembled message from the bus.
  handle(msg: N2kMessage): void {
    // SeaTalk1 heads (ST6002 …) behind a SeaTalk-STNG converter are
    // pypilot-to-st6002's; the p70s and the Axiom send group functions.
    if (msg.pgn !== PGN.groupFunction) return
    const own = this.bus.address()
    if (own === undefined || msg.dst !== own) return
    const gf = decodeGroupFunction(msg.data)
    if (!gf) return
    if (gf.functionCode === FunctionCode.command) {
      this.handleCommand(msg.src, gf)
    } else if (gf.functionCode === FunctionCode.request) {
      this.handleRequest(msg.src, gf)
    }
  }

  private ack(src: number, gf: GroupFunction, code: number = PgnErrorCode.acknowledge): void {
    this.send(acknowledgeMessage(src, gf.pgn, gf.params.size, code))
  }

  private handleRequest(src: number, gf: GroupFunction): void {
    if (gf.pgn === PGN.seatalk && isRaymarine(gf)) {
      const prop = gf.params.get(4)?.[0]
      const command = gf.params.get(5)?.[0]
      if (prop === 0x6c && command !== undefined) {
        const reply = pilotConfigurationReply(command, src, this.opts.hullType)
        if (reply) {
          this.send(reply)
          return
        }
      }
      this.opts.log(`unanswered request from ${src}: 126720 prop ${prop?.toString(16)} cmd ${command?.toString(16)}`)
      return
    }
    this.opts.log(`unanswered request from ${src} for PGN ${gf.pgn}`)
  }

  private handleCommand(src: number, gf: GroupFunction): void {
    if (!isRaymarine(gf)) {
      this.ack(src, gf, PgnErrorCode.pgnNotSupported)
      return
    }
    if (!this.status) {
      this.opts.log(`command from ${src} for ${gf.pgn}, but pypilot is not connected`)
      this.ack(src, gf, PgnErrorCode.pgnNotAvailable)
      return
    }
    switch (gf.pgn) {
      case PGN.pilotMode:
        return this.modeCommand(src, gf)
      case PGN.lockedHeading:
        return this.headingCommand(src, gf)
      case PGN.windDatum:
        return this.windCommand(src, gf)
      default:
        this.opts.log(`unsupported command from ${src} for ${gf.pgn}`)
        this.ack(src, gf, PgnErrorCode.pgnNotSupported)
    }
  }

  private run(what: string, action: () => Promise<void>): void {
    this.opts.log(what)
    // One at a time: engaging pypilot takes a few steps (mode, wait,
    // enable, check), and a head repeats a command it sees no answer to.
    this.pending++
    this.queue = this.queue
      .then(action)
      .catch((e) => this.opts.error(`${what}: ${String(e)}`))
      .finally(() => this.pending--)
      .then(() => this.poll())
  }

  private modeCommand(src: number, gf: GroupFunction): void {
    const mode = u16(gf.params.get(4))
    const sub = u16(gf.params.get(5))
    // Tack to port / Tack to starboard: the key says which way the boat
    // turns, as the Axiom's buttons are named.
    if (mode === PilotMode.unchanged && (sub === SubMode.tackPort || sub === SubMode.tackStarboard)) {
      const direction = sub === SubMode.tackPort ? 'port' : 'starboard'
      if (!this.status?.engaged) {
        this.opts.log(`tack ${direction} from ${src} refused: pilot not engaged`)
        this.ack(src, gf, PgnErrorCode.pgnNotAvailable)
        return
      }
      this.ack(src, gf)
      this.run(`tack ${direction} (from ${src})`, () => this.pilot.tack(direction))
      return
    }
    switch (mode) {
      case PilotMode.standby:
        this.ack(src, gf)
        this.onRoute = false
        this.run(`standby (from ${src})`, () => this.pilot.disengage())
        return
      case PilotMode.auto:
        this.ack(src, gf)
        this.onRoute = false
        this.run(`auto (from ${src})`, () => this.pilot.setState('auto'))
        return
      case PilotMode.wind:
        this.ack(src, gf)
        this.onRoute = false
        this.run(`wind (from ${src})`, () => this.pilot.setState('wind'))
        return
      // Steer to nav: the pilot follows the destination the plotter set
      case PilotMode.track:
      case PilotMode.trackEngaged:
        this.ack(src, gf)
        this.run(`track (from ${src})`, () => this.pilot.setState('route'))
        return
      default:
        this.opts.log(`unsupported pilot mode 0x${mode?.toString(16)} sub ${sub} from ${src}`)
        this.ack(src, gf, PgnErrorCode.notSupported)
    }
  }

  // The head sends the new target as an absolute magnetic heading; the
  // difference to the target we last reported goes to the pilot as an
  // adjustment, so true/magnetic and pypilot's own target never mix.
  private headingCommand(src: number, gf: GroupFunction): void {
    const raw = u16(gf.params.get(6)) ?? u16(gf.params.get(5))
    const wanted = raw === undefined ? undefined : decodeAngle(raw)
    const current = this.reportedTargetMagnetic
    if (wanted === undefined || current === undefined || !HEADING_STATES.has(this.status?.state ?? '')) {
      this.ack(src, gf, PgnErrorCode.pgnNotAvailable)
      return
    }
    const degrees = Math.round(wrapPi(wanted - current) / DEG)
    this.ack(src, gf)
    if (degrees === 0) return
    // Report the new target at once, so a quick second key press counts
    // from it and not from the old one.
    this.reportedTargetMagnetic = wanted
    this.commanded = { kind: 'heading', value: wanted, until: Date.now() + 3000 }
    this.send(lockedHeadingMessage(wanted))
    this.run(`adjust ${degrees}° (from ${src})`, () => this.pilot.adjust(adjustRadians(degrees)))
  }

  // In wind mode the head sends the wind angle it wants held, unsigned: the
  // one it shows plus the key pressed (the Axiom: +10 on 148° port, 212°,
  // asks for 222°, i.e. 138° port). As an EV-1 does, the pilot holds that
  // angle: the keys change only the wind angle, through 0° and 180° too.
  // Turning to starboard makes the signed angle smaller, and an
  // adjustment is "+ turns the boat to starboard", so the adjustment is the
  // change in angle with the sign turned round.
  private windCommand(src: number, gf: GroupFunction): void {
    const raw = u16(gf.params.get(4))
    const wanted = raw === undefined ? undefined : decodeAngle(raw)
    const current = this.reportedTargetWind
    if (wanted === undefined || current === undefined || this.status?.state !== 'wind') {
      this.ack(src, gf, PgnErrorCode.pgnNotAvailable)
      return
    }
    const degrees = Math.round(wrapPi(wanted - current) / DEG)
    this.ack(src, gf)
    if (degrees === 0) return
    const starboard = -degrees
    const signed = wrapPi(current + degrees * DEG)
    this.reportedTargetWind = signed
    this.commanded = { kind: 'wind', value: signed, until: Date.now() + 3000 }
    this.send(windDatumMessage(signed, this.windAngle()))
    this.run(`wind angle ${(signed / DEG).toFixed(0)}° (${degrees > 0 ? '+' : ''}${degrees}°) → adjust ${starboard}° (from ${src})`, () =>
      this.pilot.adjust(adjustRadians(starboard))
    )
  }

}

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
  HullType,
  PgnErrorCode,
  acknowledgeMessage,
  decodeAngle,
  decodeGroupFunction,
  deviceIdentificationMessage,
  windDatumMessage,
  headingTrackControlMessage,
  SteeringMode,
  isRaymarine,
  SOURCE_QUERY,
  sourceQueryReply,
  MDS_QUERY,
  mdsQueryReply,
  mdsSelectReply,
  SOURCE_DETAIL,
  sourceDetailReply,
  lockedHeadingMessage,
  pilotHeadingMessage,
  pilotModeMessage,
  seatalkModeDatagram,
  decodeSilenceAlarm,
  AlarmGroup,
  AlarmId,
  u16,
  type GroupFunction
} from '../n2k/raymarine.js'
import { ROUTE_LIST, decodeRouteList, type Position } from '../n2k/route.js'
import { PilotSetup, SETUP_CATALOG, SETUP_PARAMETER, settingName } from './setup.js'
import { Alarms, OffCourse, type OffCourseOptions } from './alarms.js'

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
  // someone chose the mode it is in, it did not fall back to it by itself
  chosen?: boolean
  // where the boat points, in the target's reference (for the off-course
  // alarm)
  heading?: number
  // a tack is going on
  tacking?: boolean
  // a drive fault the pilot reports (pypilot servo.flags), else empty
  driveFault?: string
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
  // Near a waypoint: leave the route for the course over ground the pilot
  // steers now (pypilot gps). A pilot without it keeps to the route.
  holdCourse?(): Promise<void>
  // the pilot has a route it can follow now
  routeOffered?(): boolean
  // Engage in one of the provider's own modes (pypilot gps or compass).
  setMode?(mode: string): Promise<void>
  // The provider's own settings, for the Axiom's pilot set-up page: read
  // (undefined while unknown) and write (throws when not connected).
  setting?(name: string): number | undefined
  set?(name: string, value: number): void
}

// Live boat data: heading and rudder from pypilot, the rest from Signal K.
export interface Navigation {
  // for a source without a magnetic heading
  headingTrue?(): number | undefined
  headingMagnetic(): number | undefined
  variation(): number | undefined
  windAngleApparent(): number | undefined
  // true wind angle, signed like the apparent one
  windAngleTrue?(): number | undefined
  // whether the Course API has a destination; undefined when not known
  hasDestination?(): boolean | undefined
  // read the destination anew, before each poll
  refresh?(): Promise<void>
  // radians, + to starboard
  rudderAngle?(): number | undefined
  // the waypoint steered to, as a string to compare; undefined when none
  nextPoint?(): string | undefined
  // metres from the boat to it
  pointDistance?(): number | undefined
  // the boat is past it on the leg
  pointBehind?(): boolean | undefined
  // start the leg at the boat, so that the cross track error is 0
  restartLeg?(): Promise<void>
  // the plotter stopped navigating to this point: clear the destination if
  // it is that one; whether it was
  plotterStopped?(point: Position): Promise<boolean>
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
  // on the route, when the plotter moves on to the next waypoint: follow at
  // once (auto), hold the heading until the Axiom confirms (confirm), or
  // hold the heading and leave the route (hold)
  waypointAdvance?: 'auto' | 'confirm' | 'hold'
  // off-course alarm; undefined: none
  offCourse?: OffCourseOptions
  // Pilot Drive Stopped on a drive fault
  driveStoppedAlarm?: boolean
  log: (msg: string) => void
  error: (msg: string) => void
}

// The set-up page closes by itself after this long (ms), should the Axiom
// never say so.
const SETUP_TIMEOUT = 10 * 60 * 1000

// This near the waypoint (m) the pilot stops steering for it: the bearing to
// it swings round as the boat passes (19 Dec 2026: 258° to 43° in two
// seconds, at the end of a route).
const HOLD_DISTANCE = 50
// A new waypoint within this time (ms) after passing the old one is steered
// to without asking.
const RESUME_WINDOW = 30 * 1000
// The boat has not passed it after this long (ms): as if it had.
const PASS_TIMEOUT = 3 * 60 * 1000
// A destination that goes this near the waypoint (m) is the end of the route
// (Freeboard closes it at its arrival circle), not a Stop on the way.
const END_DISTANCE = 150

const HEADING_STATES = new Set(['auto', 'gps', 'route'])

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
    // pypilot's gps mode has no Raymarine mode of its own: Track is nearest
    case 'gps':
      return PilotMode.trackEngaged
    case 'auto':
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
  private readonly hullType: number
  private readonly setup: PilotSetup
  // the Axiom's pilot set-up page is open until then (ms)
  private setupUntil = 0
  private readonly alarms = new Alarms()
  private readonly offCourse: OffCourse | undefined
  // a waypoint advance waits for the Axiom to confirm it
  private waypointPending = false
  // the pilot has taken the hold of a waypoint advance
  private waypointHeld = false
  private lastPoint: string | undefined
  // what each plotter on the bus steers to, from its route list
  private readonly plotterPoints = new Map<number, Position>()
  // holding the course near this waypoint since then, and once it is passed
  // until when a new one is taken
  private near: { point: string; since: number; until?: number } | undefined
  // the waypoint was seen ahead of the boat on this leg
  private ahead: string | undefined
  // the route complete alarm is on, since this pilot state (undefined: the
  // pilot is still changing over)
  private routeEnded: { state?: string | null } | undefined
  // polls without a destination near the waypoint
  private pointMissing = 0
  // from the boat to the waypoint when last on the route
  private lastDistance: number | undefined

  constructor(
    private readonly bus: Bus,
    private readonly pilot: Pilot,
    private readonly nav: Navigation,
    private readonly opts: BridgeOptions
  ) {
    this.hullType = opts.hullType ?? HullType.sail
    this.offCourse = opts.offCourse ? new OffCourse(opts.offCourse) : undefined
    this.setup = new PilotSetup({
      hullType: () => this.hullType,
      setting: (name) => this.pilot.setting?.(name),
      set: (name, value) => {
        if (!this.pilot.set) throw new Error('the pilot has no settings')
        this.pilot.set(name, value)
      }
    })
  }

  // The set-up page counts as open while the Axiom keeps it so, and only
  // with the pilot in standby.
  private inSetup(now = Date.now()): boolean {
    return now < this.setupUntil && !this.status?.engaged
  }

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

  async poll(now = Date.now()): Promise<void> {
    if (this.polling) return
    this.polling = true
    try {
      await this.nav.refresh?.()
      this.status = await this.pilot.status()
    } catch (e) {
      this.status = undefined
      this.opts.error(`pypilot status: ${String(e)}`)
    } finally {
      this.polling = false
    }
    this.watchArrival(now)
    this.watchRoute()
    this.watchWaypoint()
    this.watchAlarms()
  }

  // The plotter does not say which waypoint is the last one, so near every
  // waypoint (or past it) the pilot goes over to the course it steers, and
  // back on the route when a new waypoint comes. An Axiom that advances by
  // itself does so earlier, about 90 m off, and nothing of this is seen.
  private watchArrival(now: number): void {
    if (this.pending > 0 || this.waypointPending || !this.pilot.holdCourse) return
    const s = this.status
    const point = this.nav.nextPoint?.()
    if (this.routeEnded) {
      this.routeEnded.state ??= s?.state
      if (!s?.engaged || s.state !== this.routeEnded.state) {
        this.routeEnded = undefined
        this.alarms.clear(AlarmId.pilotRouteComplete)
      }
    }
    if (!s?.engaged) {
      this.near = undefined
      this.ahead = undefined
      return
    }
    const near = this.near
    if (near) {
      if (s.state !== 'gps' && s.state !== 'route') {
        // someone chose another mode
        this.near = undefined
        return
      }
      if (near.until === undefined) {
        const distance = this.nav.pointDistance?.()
        const closing = point === near.point && this.nav.pointBehind?.() === false && distance !== undefined && distance <= HOLD_DISTANCE
        // a new waypoint is taken below, whenever it comes before that
        if (point === undefined || (point === near.point && !closing) || now - near.since >= PASS_TIMEOUT) near.until = now + RESUME_WINDOW
      }
      if (near.until !== undefined && now >= near.until) {
        this.near = undefined
        if (s.state === 'gps' && point !== undefined) {
          this.opts.log('no new waypoint: staying on the course')
          this.routeComplete()
        }
      } else if (point === undefined || point === near.point) {
        // Track from another head would turn the boat back to it
        if (s.state === 'route') this.holdCourse()
        this.pointMissing = point === undefined ? this.pointMissing + 1 : 0
        if (this.pointMissing === 2) this.routeComplete()
        return
      } else if (s.state === 'gps') {
        this.newWaypoint()
        return
      } else {
        this.near = undefined
      }
    }
    if (s.state !== 'route' || point === undefined) return
    const distance = this.nav.pointDistance?.()
    const behind = this.nav.pointBehind?.()
    this.lastDistance = distance
    if (behind === false) this.ahead = point
    if ((distance !== undefined && distance < HOLD_DISTANCE) || (behind && this.ahead === point)) {
      this.near = { point, since: now }
      this.pointMissing = 0
      this.ahead = undefined
      this.holdCourse()
    }
  }

  private routeComplete(): void {
    this.routeEnded ??= {}
    this.raise(AlarmId.pilotRouteComplete)
  }

  private holdCourse(): void {
    this.onRoute = false
    this.run('near the waypoint: holding the course over ground', () => this.pilot.holdCourse!())
  }

  private newWaypoint(): void {
    const how = this.opts.waypointAdvance ?? 'auto'
    if (how !== 'auto') {
      this.near = undefined
      this.waypointPending = how === 'confirm'
      this.waypointHeld = true
      this.raise(AlarmId.pilotWaypointAdvance)
      return
    }
    if (this.pilot.routeOffered?.() === false) return
    this.run('new waypoint: back on the route', () => this.backOnRoute())
  }

  private async backOnRoute(): Promise<void> {
    try {
      await this.nav.restartLeg?.()
    } catch (e) {
      this.opts.log(`cross track error not reset: ${String(e)}`)
    }
    // not over a mode chosen meanwhile, and never out of standby
    const s = await this.pilot.status()
    if (!s?.engaged || s.state !== 'gps') return
    await this.pilot.setState('route')
    this.near = undefined
  }

  // The plotter moved on to the next waypoint (Signal K's next point
  // changed) under a pilot on the route. With "confirm" the pilot holds the
  // current heading, the Axiom is told Track waiting for confirmation and
  // shows Pilot Way Point Advance; it confirms by silencing that or with
  // Track again. With "hold" it holds the heading, with the alarm, and stays
  // so. Back on the route from anywhere else (another head, pypilot itself)
  // confirms it as well, and wind mode drops it.
  private watchWaypoint(): void {
    if (this.pending > 0) return
    const point = this.nav.nextPoint?.()
    const last = this.lastPoint
    this.lastPoint = point
    const s = this.status
    if (!s?.engaged) this.endWaypoint()
    else if (this.waypointHeld && (s.state === 'route' || s.state === 'wind')) {
      this.opts.log(`waypoint advance ${s.state === 'route' ? 'confirmed' : 'dropped'}: pilot put in ${s.state} elsewhere`)
      this.endWaypoint()
    }
    const how = this.opts.waypointAdvance ?? 'auto'
    if (how === 'auto' || !this.pilot.routeLost || this.waypointPending) return
    if (!s?.engaged || s.state !== 'route') return
    if (last === undefined || point === undefined || last === point) return
    this.onRoute = false
    this.waypointPending = how === 'confirm'
    this.raise(AlarmId.pilotWaypointAdvance)
    this.run(`waypoint advance: holding the current heading${how === 'confirm' ? ' until the Axiom confirms' : ''}`, async () => {
      await this.pilot.routeLost!()
      this.waypointHeld = true
    })
    if (this.waypointPending) this.send(pilotModeMessage(PilotMode.track, SubMode.waypointConfirm))
  }

  private endWaypoint(): void {
    this.waypointPending = false
    this.waypointHeld = false
    this.alarms.clear(AlarmId.pilotWaypointAdvance)
  }

  private raise(id: number): void {
    const m = this.alarms.raise(id)
    if (!m) return
    this.opts.log(`alarm ${id} on`)
    this.send(m)
  }

  private watchAlarms(now = Date.now()): void {
    const s = this.status
    if (this.offCourse) {
      const on = this.offCourse.update(
        {
          steering: !!s?.engaged && HEADING_STATES.has(s.state ?? '') && !this.waypointPending,
          target: s?.target ?? undefined,
          heading: s?.heading,
          mode: s?.engaged ? `${s.state}/${s.mode ?? ''}` : '',
          tacking: s?.tacking
        },
        now
      )
      if (on) this.raise(AlarmId.pilotOffCourse)
      else this.alarms.clear(AlarmId.pilotOffCourse)
    }
    if (this.opts.driveStoppedAlarm) {
      // a fault while steering; cleared once pypilot no longer reports it
      if (s?.driveFault) {
        if (s.engaged || this.alarms.isOn(AlarmId.pilotDriveStopped)) {
          if (!this.alarms.isOn(AlarmId.pilotDriveStopped)) this.opts.log(`drive fault: ${s.driveFault}`)
          this.raise(AlarmId.pilotDriveStopped)
        }
      } else if (s) {
        this.alarms.clear(AlarmId.pilotDriveStopped)
      }
    }
  }

  // Stop goto on the plotter takes the destination away under a pilot on
  // the route. pypilot then keeps steering the last bearing and after a few
  // seconds drops into gps on an old course on its own (seen at anchor on
  // 27 Nov 2026: 72° with the boat heading 134°). Two polls in a row with no
  // destination, or engaged in another mode nobody asked for, and the pilot
  // is told to hold the current heading, as a Raymarine pilot does when it
  // loses its nav data. A mode chosen elsewhere (Signal K, pypilot's own
  // page) is left alone.
  private watchRoute(): void {
    const s = this.status
    if (this.pending > 0 || this.waypointPending) return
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
    if (destination === false && this.lastDistance !== undefined && this.lastDistance < END_DISTANCE) this.routeComplete()
    if (s.state !== 'route' && s.chosen) {
      this.opts.log(`route left: ${s.mode ?? s.state} chosen elsewhere`)
      return
    }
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

  // pypilot in gps mode while there is a destination: not 385 (the
  // word for Track) but Auto, else the Axiom takes the route to be
  // followed and does not send Track (under way, 19 Dec 2026).
  private mode(): number {
    if (!this.near && this.status?.engaged && this.status.state === 'gps' && this.nav.hasDestination?.() === true) return PilotMode.auto
    return modeFor(this.status)
  }

  sendStatus(): void {
    const mode = this.inSetup() ? PilotMode.setup : this.waypointPending ? PilotMode.track : this.mode()
    this.send(pilotModeMessage(mode, this.waypointPending ? SubMode.waypointConfirm : 0))
    for (const m of this.alarms.tick()) this.send(m)
    if (this.opts.sendSeatalkModeDatagram) {
      this.send(seatalkModeDatagram(mode !== PilotMode.standby))
    }
  }

  // The steering state as a course computer reports it in 127237; its
  // rudder limit may be what the Axiom scales its rudder bar by.
  sendHeadingTrackControl(): void {
    const s = this.status
    const mode = this.mode()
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
    const t = this.nav.headingTrue?.()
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
    if (msg.pgn === PGN.silenceAlarm) return this.silenced(msg)
    if (msg.pgn === ROUTE_LIST) return this.routeList(msg)
    if (msg.pgn === PGN.seatalk) {
      const reply = msg.dst === this.bus.address() ? mdsSelectReply(msg.data, msg.src) : undefined
      if (reply) this.send(reply)
      return
    }
    // SeaTalk1 heads (ST6002 …) behind a SeaTalk-STNG converter are
    // pypilot-to-st6002's; the Axiom sends group functions.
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

  // Stop Navigation: the Axiom sends an empty route list within a second.
  // Signal K counts it as navigation data still coming and keeps the
  // destination for another 15 s (19 Dec 2026), with the pilot still on the
  // old route. A plotter that goes off sends no empty list.
  private routeList(msg: N2kMessage): void {
    const r = decodeRouteList(msg.data)
    if (r === undefined) return
    if (r !== 'empty') {
      this.plotterPoints.set(msg.src, r)
      return
    }
    const point = this.plotterPoints.get(msg.src)
    this.plotterPoints.delete(msg.src)
    if (!point || !this.nav.plotterStopped) return
    this.nav.plotterStopped(point).then(
      (cleared) => cleared && this.opts.log(`navigation stopped on the plotter (${msg.src}): destination cleared`),
      (e) => this.opts.error(`destination not cleared: ${String(e)}`)
    )
  }

  // The Axiom silenced an alarm (broadcast). Silencing Pilot Way Point
  // Advance confirms it.
  private silenced(msg: N2kMessage): void {
    const a = decodeSilenceAlarm(msg.data)
    if (!a || a.group !== AlarmGroup.autopilot) return
    if (!this.alarms.silence(a.id)) return
    this.opts.log(`alarm ${a.id} silenced (from ${msg.src})`)
    if (a.id === AlarmId.pilotRouteComplete) this.alarms.clear(a.id)
    if (a.id === AlarmId.pilotWaypointAdvance) {
      if (this.waypointPending) this.confirmWaypoint(msg.src)
      else this.alarms.clear(a.id)
    }
  }

  private confirmWaypoint(src: number): void {
    this.endWaypoint()
    const inGps = this.status?.state === 'gps'
    this.run(`waypoint advance confirmed (from ${src}): back on the route`, () => (inGps ? this.backOnRoute() : this.pilot.setState('route')))
  }

  private ack(src: number, gf: GroupFunction, code: number = PgnErrorCode.acknowledge): void {
    this.send(acknowledgeMessage(src, gf.pgn, gf.params.size, code))
  }

  private handleRequest(src: number, gf: GroupFunction): void {
    if (gf.pgn === PGN.seatalk && isRaymarine(gf)) {
      const prop = gf.params.get(4)?.[0]
      const field5 = gf.params.get(5) ?? []
      const command = field5[0]
      if (prop === SOURCE_QUERY[0] && command === SOURCE_QUERY[1]) {
        this.send(sourceQueryReply(src))
        return
      }
      // f0 85 comes as field 4 = f0 followed by 85 where field 5 would be
      // the sub-command follows as field 5 (05 <sub> …)
      const mds = gf.params.get(MDS_QUERY[1])
      if (prop === MDS_QUERY[0] && mds) {
        this.send(mdsQueryReply(src, mds))
        return
      }
      // f0 7d: field 5 is 7d 06 <a> <b>
      if (prop === SOURCE_DETAIL[0] && command === SOURCE_DETAIL[1] && field5.length >= 4) {
        this.send(sourceDetailReply(src, field5[2], field5[3]))
        return
      }
      if (command !== undefined) {
        const reply =
          prop === SETUP_PARAMETER ? this.setup.parameter(command, src) : prop === SETUP_CATALOG ? this.setup.catalog(field5, src) : undefined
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
    if (gf.pgn === PGN.seatalk) return this.setupWrite(src, gf)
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

  // A setting changed on the Axiom's set-up page. The EV-1 acknowledges the
  // five fields (field 6, the value, is inside field 5 here) and answers with
  // the setting's new value.
  private setupWrite(src: number, gf: GroupFunction): void {
    const count = gf.params.size + 1
    if (gf.params.get(4)?.[0] !== SETUP_PARAMETER) {
      this.opts.log(`unsupported 126720 command from ${src}: prop ${gf.params.get(4)?.[0]?.toString(16)}`)
      this.send(acknowledgeMessage(src, gf.pgn, count, PgnErrorCode.notSupported))
      return
    }
    const { id, result } = this.setup.write(gf.params.get(5) ?? [])
    const name = settingName(id)
    const code = result === 'ok' ? PgnErrorCode.acknowledge : result === 'unavailable' ? PgnErrorCode.pgnNotAvailable : PgnErrorCode.notSupported
    const why = result === 'jump' ? 'refused, not a small step from the value shown' : result
    this.opts.log(`set-up page: ${name} from ${src}: ${why}`)
    this.send(acknowledgeMessage(src, gf.pgn, count, code))
    const reply = id === undefined ? undefined : this.setup.parameter(id, src)
    if (reply) this.send(reply)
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
    if (mode !== PilotMode.setup && mode !== PilotMode.unchanged) this.setupUntil = 0
    const confirming = this.waypointPending
    if (mode !== PilotMode.unchanged && mode !== PilotMode.setup) this.endWaypoint()
    switch (mode) {
      // The Axiom's pilot set-up page opens. The EV-1 is in standby then; an
      // engaged pilot is not taken out of steering for it.
      case PilotMode.setup:
        if (this.status?.engaged) {
          this.opts.log(`set-up page from ${src} refused: pilot engaged`)
          this.ack(src, gf, PgnErrorCode.pgnNotAvailable)
          return
        }
        this.ack(src, gf)
        this.setupUntil = Date.now() + SETUP_TIMEOUT
        this.opts.log(`set-up page open (from ${src})`)
        this.sendStatus()
        return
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
        if (confirming) return this.confirmWaypoint(src)
        if (this.near && this.near.point === this.nav.nextPoint?.()) {
          this.opts.log(`track (from ${src}): waiting for the next waypoint`)
          return
        }
        // Without a destination there is nothing to follow: pypilot's gps
        // mode holds the course over ground.
        if (this.nav.hasDestination?.() === false && this.pilot.setMode) {
          this.onRoute = false
          this.run(`track without a destination (from ${src}): gps`, () => this.pilot.setMode!('gps'))
          return
        }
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
    this.offCourse?.newTarget(Date.now())
    this.commanded = {
      kind: 'heading',
      value: wanted,
      until: Date.now() + 3000
    }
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

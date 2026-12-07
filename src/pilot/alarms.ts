// Pilot alarms on the Axiom. A Raymarine course computer raises an alarm by
// sending it (65288) once a second while it lasts; the Axiom shows it and
// silences it with 65361, after which the alarm goes on as "silenced". When
// the condition is over, the EV-1 sends it as clear for a few seconds.

import type { OutMessage } from '../n2k/n2k.js'
import { AlarmId, AlarmStatus, alarmMessage } from '../n2k/raymarine.js'

const DEG = Math.PI / 180

// how many times a cleared alarm goes out as clear
const CLEAR_REPEATS = 3

export class Alarms {
  private readonly list = new Map<number, { status: number; clearing?: number }>()

  // Returns the message to send at once when the alarm is new; one already
  // on (silenced or not) stays as it is.
  raise(id: number): OutMessage | undefined {
    const a = this.list.get(id)
    if (a && a.clearing === undefined) return undefined
    this.list.set(id, { status: AlarmStatus.active })
    return alarmMessage(id, AlarmStatus.active)
  }

  clear(id: number): void {
    const a = this.list.get(id)
    if (a && a.clearing === undefined) a.clearing = CLEAR_REPEATS
  }

  // Whether the alarm was on.
  silence(id: number): boolean {
    const a = this.list.get(id)
    if (!a || a.clearing !== undefined) return false
    a.status = AlarmStatus.silenced
    return true
  }

  isOn(id: number): boolean {
    const a = this.list.get(id)
    return !!a && a.clearing === undefined
  }

  // The messages of the once-a-second round.
  tick(): OutMessage[] {
    const out: OutMessage[] = []
    for (const [id, a] of this.list) {
      if (a.clearing === undefined) {
        out.push(alarmMessage(id, a.status))
      } else {
        out.push(alarmMessage(id, AlarmStatus.clear))
        if (--a.clearing <= 0) this.list.delete(id)
      }
    }
    return out
  }
}

export interface OffCourseOptions {
  // radians; the alarm comes on above it
  limit: number
  // ms the difference must last
  delay: number
  // ms after a new target, a mode change or a tack in which it is not checked
  quiet?: number
}

// The alarm goes off again only this far under the limit.
const HYSTERESIS = 5 * DEG
// A target that moves more than this between two readings is a new target.
const TARGET_STEP = 3 * DEG
const QUIET = 30_000

const wrap = (rad: number): number => {
  const twoPi = 2 * Math.PI
  let r = ((rad % twoPi) + twoPi) % twoPi
  if (r > Math.PI) r -= twoPi
  return r
}

export interface CourseReading {
  // the pilot steers to a heading (auto, No Drift, route)
  steering: boolean
  // what the pilot holds and where the boat points, in the same reference
  target?: number
  heading?: number
  // engaged mode, to see it change
  mode: string
  tacking?: boolean
}

// Off course: the boat more than `limit` off the pilot's target for `delay`
// on end. Not checked in wind mode, nor for `quiet` ms after the target or
// the mode changed or a tack, while the boat turns to it.
export class OffCourse {
  private mode = ''
  private target: number | undefined
  private quietUntil = 0
  private since: number | undefined
  on = false

  constructor(private readonly opts: OffCourseOptions) {}

  // A new target from a head, before the pilot reports it.
  newTarget(now: number): void {
    this.quietUntil = now + (this.opts.quiet ?? QUIET)
  }

  // Whether the alarm should be on now.
  update(r: CourseReading, now: number): boolean {
    if (r.mode !== this.mode) {
      this.mode = r.mode
      this.newTarget(now)
    }
    if (!r.steering || r.target === undefined || r.heading === undefined) {
      this.target = undefined
      return this.off()
    }
    if (r.tacking || (this.target !== undefined && Math.abs(wrap(r.target - this.target)) > TARGET_STEP)) this.newTarget(now)
    this.target = r.target
    if (now < this.quietUntil) return this.off()
    const error = Math.abs(wrap(r.heading - r.target))
    if (this.on) {
      if (error < this.opts.limit - HYSTERESIS) return this.off()
      return true
    }
    if (error <= this.opts.limit) {
      this.since = undefined
      return false
    }
    this.since ??= now
    if (now - this.since >= this.opts.delay) this.on = true
    return this.on
  }

  private off(): false {
    this.since = undefined
    this.on = false
    return false
  }
}

export { AlarmId }

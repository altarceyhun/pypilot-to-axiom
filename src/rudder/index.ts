// Rudder angle to NMEA 2000, in place of signalk-rudder-n2k:
// steering.rudderAngle (radians, + to starboard, as in Signal K) goes out
// as PGN 127245 Rudder, so the Axiom's rudder bar and any instrument show
// it. Written anew for this plugin.
//
// It is sent from the plugin's own node (address 204), as a Raymarine
// course computer reports its rudder reference. Values that came from
// NMEA 2000 are left out, so a 127245 coming back into Signal K is never
// sent again.

import type { Context, Module } from '../module.js'
import type { OutMessage } from '../n2k/n2k.js'
import { Forwarder, finite, follow, isN2kSource } from '../n2k/forward.js'

const RAD_PER_UNIT = 1e-4
const NOT_AVAILABLE = 0x7fff

// PGN 127245: instance, direction order (3 bits; 0 no order) and 5
// reserved bits, angle order, position, 2 reserved bytes. Angles are
// signed, 1e-4 rad.
export function rudderMessage(position: number, instance = 0): OutMessage {
  const raw = Math.round(position / RAD_PER_UNIT)
  const p = raw > 32766 || raw < -32767 ? NOT_AVAILABLE : raw & 0xffff
  return {
    pgn: 127245,
    dst: 255,
    prio: 2,
    data: [instance & 0xff, 0xf8, NOT_AVAILABLE & 0xff, NOT_AVAILABLE >> 8, p & 0xff, p >> 8, 0xff, 0xff]
  }
}

export interface RudderOptions {
  send: (position: number) => void
  // at most one message per this many ms
  intervalMs: number
  // only this $source; empty: any source that is not NMEA 2000
  source?: string
  invert?: boolean
  now?: () => number
}

// steering.rudderAngle, the sign turned round when told.
export class RudderSender extends Forwarder<number> {
  constructor(o: RudderOptions) {
    super({
      ...o,
      read: (v) => {
        const n = finite(v)
        return n === undefined ? undefined : o.invert ? -n : n
      }
    })
  }
}

export { isN2kSource }

export function rudderModule(ctx: Context): Module {
  const { app, config: c, log, error } = ctx
  const instance = c.rudderInstance ?? 0
  const sender = new RudderSender({
    intervalMs: c.rudderInterval ?? 200,
    source: c.rudderSource || undefined,
    invert: c.rudderInvert,
    send: (position) => {
      if (!ctx.bus || ctx.bus.address() === undefined) return
      ctx.bus.send(rudderMessage(position, instance))
    }
  })
  let unsubscribe: (() => void) | undefined
  return {
    name: 'rudder',
    start() {
      unsubscribe = follow(app, 'steering.rudderAngle', (u) => {
        try {
          sender.update(u)
        } catch (e) {
          error(`rudder: ${String(e)}`)
        }
      })
      if (!unsubscribe) {
        error('rudder: no Signal K stream for steering.rudderAngle')
        return
      }
      log(`rudder: steering.rudderAngle → 127245 from address ${c.preferredAddress}`)
    },
    stop() {
      unsubscribe?.()
      unsubscribe = undefined
    },
    status() {
      const n = sender.counts()
      return n.sent > 0 ? 'rudder sent' : n.skipped > 0 ? 'rudder: only NMEA 2000 values, none sent' : 'rudder: no value yet'
    }
  }
}

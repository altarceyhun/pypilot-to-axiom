// Rudder angle to NMEA 2000, in place of signalk-rudder-n2k: the angle of
// pypilot's rudder sensor, straight from pypilot, goes out as PGN 127245
// Rudder, so the Axiom's rudder bar and any instrument show it.
//
// It is sent from the plugin's own node (address 204), as a Raymarine
// course computer reports its rudder reference.

import type { Context, Module } from '../module.js'
import type { OutMessage } from '../n2k/n2k.js'
import { Repeater } from '../n2k/repeat.js'
import { rudder } from '../pilot/boat.js'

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

export function rudderModule(ctx: Context): Module {
  const { bus, pypilot, config: c, error } = ctx
  const repeater = new Repeater<number>({
    intervalMs: c.rudderInterval,
    read: () => rudder(pypilot),
    send: (r) => {
      if (bus?.address() !== undefined) bus.send(rudderMessage(c.rudderInvert ? -r : r, c.rudderInstance))
    },
    error: (e) => error(`rudder: ${e}`)
  })
  return {
    name: 'rudder',
    start: () => repeater.start(),
    stop: () => repeater.stop(),
    status: () => (repeater.active ? 'rudder sent' : 'rudder: no angle from pypilot')
  }
}

// Heading to NMEA 2000: the heading of pypilot's compass, straight from
// pypilot, goes out as PGN 127250 from the pilot's own address, as an EV-1
// sends the heading of its sensor: magnetic, deviation and variation not
// available, ten times a second. The Axiom then lists the pilot as a
// heading source.

import type { Context, Module } from '../module.js'
import type { OutMessage } from '../n2k/n2k.js'
import { Repeater } from '../n2k/repeat.js'
import { heading } from '../pilot/boat.js'

const TWO_PI = 2 * Math.PI

// PGN 127250: SID, heading (unsigned, 1e-4 rad), deviation and variation
// (signed, not available), reference (2 bits, 1 = magnetic) and reserved
// bits set.
export function headingMessage(magnetic: number): OutMessage {
  const h = Math.round((((magnetic % TWO_PI) + TWO_PI) % TWO_PI) / 1e-4) % 62832
  return { pgn: 127250, dst: 255, prio: 2, data: [0xff, h & 0xff, h >> 8, 0xff, 0x7f, 0xff, 0x7f, 0xfd] }
}

export function headingModule(ctx: Context): Module {
  const { bus, pypilot, config: c, error } = ctx
  const repeater = new Repeater<number>({
    intervalMs: c.headingInterval,
    read: () => heading(pypilot),
    send: (h) => {
      if (bus?.address() !== undefined) bus.send(headingMessage(h))
    },
    error: (e) => error(`heading: ${e}`)
  })
  return { name: 'heading', start: () => repeater.start(), stop: () => repeater.stop() }
}

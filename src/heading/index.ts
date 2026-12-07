// Heading to NMEA 2000: navigation.headingMagnetic (from pypilot's IMU here)
// goes out as PGN 127250 from the pilot's own address, as an EV-1 sends the
// heading of its sensor: magnetic, deviation and variation not available,
// ten times a second. The Axiom then lists the pilot as a heading source.

import type { Context, Module } from '../module.js'
import type { OutMessage } from '../n2k/n2k.js'
import { Forwarder, finite, follow } from '../n2k/forward.js'

const TWO_PI = 2 * Math.PI

// PGN 127250: SID, heading (unsigned, 1e-4 rad), deviation and variation
// (signed, not available), reference (2 bits, 1 = magnetic) and reserved
// bits set.
export function headingMessage(magnetic: number): OutMessage {
  const h = Math.round((((magnetic % TWO_PI) + TWO_PI) % TWO_PI) / 1e-4) % 62832
  return { pgn: 127250, dst: 255, prio: 2, data: [0xff, h & 0xff, h >> 8, 0xff, 0x7f, 0xff, 0x7f, 0xfd] }
}

export const readHeading = (v: unknown): number | undefined => finite(v)

export function headingModule(ctx: Context): Module {
  const { app, config: c, log, error } = ctx
  const bus = ctx.bus
  const sender = new Forwarder<number>({
    intervalMs: c.headingInterval ?? 100,
    read: readHeading,
    send: (h) => {
      if (!bus || bus.address() === undefined) return
      bus.send(headingMessage(h))
    }
  })
  let unsubscribe: (() => void) | undefined
  return {
    name: 'heading',
    start() {
      if (!bus) {
        error('heading: no NMEA 2000 node')
        return
      }
      unsubscribe = follow(app, 'navigation.headingMagnetic', (u) => {
        try {
          sender.update(u)
        } catch (e) {
          error(`heading: ${String(e)}`)
        }
      })
      if (!unsubscribe) error('heading: no Signal K stream for navigation.headingMagnetic')
      else log('heading: navigation.headingMagnetic → 127250 from the pilot')
    },
    stop() {
      unsubscribe?.()
      unsubscribe = undefined
    }
  }
}

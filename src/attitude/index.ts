// Attitude to NMEA 2000: yaw, pitch and roll of pypilot's IMU, straight
// from pypilot, go out as PGN 127257 from the pilot's own address, as a
// Raymarine course computer sends the attitude of its sensor. The Axiom
// shows heel and pitch from it.

import type { Context, Module } from '../module.js'
import type { OutMessage } from '../n2k/n2k.js'
import { Repeater } from '../n2k/repeat.js'
import { attitude, type Attitude } from '../pilot/boat.js'

const NOT_AVAILABLE = 0x7fff

const angle = (rad: number | undefined): number => {
  if (rad === undefined) return NOT_AVAILABLE
  const raw = Math.round(rad / 1e-4)
  return raw > 32766 || raw < -32767 ? NOT_AVAILABLE : raw & 0xffff
}

// PGN 127257: SID, yaw, pitch, roll (signed, 1e-4 rad), reserved.
export function attitudeMessage(a: Attitude): OutMessage {
  const y = angle(a.yaw)
  const p = angle(a.pitch)
  const r = angle(a.roll)
  return { pgn: 127257, dst: 255, prio: 3, data: [0xff, y & 0xff, y >> 8, p & 0xff, p >> 8, r & 0xff, r >> 8, 0xff] }
}

export function attitudeModule(ctx: Context): Module {
  const { bus, pypilot, config: c, error } = ctx
  const repeater = new Repeater<Attitude>({
    intervalMs: c.attitudeInterval,
    read: () => attitude(pypilot),
    send: (a) => {
      if (bus?.address() !== undefined) bus.send(attitudeMessage(a))
    },
    error: (e) => error(`attitude: ${e}`)
  })
  return { name: 'attitude', start: () => repeater.start(), stop: () => repeater.stop() }
}

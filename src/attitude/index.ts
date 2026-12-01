// Attitude to NMEA 2000: navigation.attitude (yaw, pitch, roll in radians,
// from pypilot's IMU here) goes out as PGN 127257 from the pilot's own
// address, as a Raymarine course computer sends the attitude of its sensor.
// The Axiom shows heel and pitch from it.

import type { Context, Module } from '../module.js'
import type { OutMessage } from '../n2k/n2k.js'
import { Forwarder, finite, follow } from '../n2k/forward.js'

const NOT_AVAILABLE = 0x7fff

const angle = (rad: number | undefined): number => {
  if (rad === undefined) return NOT_AVAILABLE
  const raw = Math.round(rad / 1e-4)
  return raw > 32766 || raw < -32767 ? NOT_AVAILABLE : raw & 0xffff
}

export interface Attitude {
  yaw?: number
  pitch?: number
  roll?: number
}

// PGN 127257: SID, yaw, pitch, roll (signed, 1e-4 rad), reserved.
export function attitudeMessage(a: Attitude): OutMessage {
  const y = angle(a.yaw)
  const p = angle(a.pitch)
  const r = angle(a.roll)
  return { pgn: 127257, dst: 255, prio: 3, data: [0xff, y & 0xff, y >> 8, p & 0xff, p >> 8, r & 0xff, r >> 8, 0xff] }
}

// A Signal K attitude object, or undefined when it has neither pitch nor
// roll.
export function readAttitude(v: unknown): Attitude | undefined {
  if (!v || typeof v !== 'object') return undefined
  const o = v as Record<string, unknown>
  const a = { yaw: finite(o.yaw), pitch: finite(o.pitch), roll: finite(o.roll) }
  return a.pitch === undefined && a.roll === undefined ? undefined : a
}

export function attitudeModule(ctx: Context): Module {
  const { app, config: c, log, error } = ctx
  const bus = ctx.bus
  const sender = new Forwarder<Attitude>({
    intervalMs: c.attitudeInterval ?? 200,
    read: readAttitude,
    send: (a) => {
      if (!bus || bus.address() === undefined) return
      bus.send(attitudeMessage(a))
    }
  })
  let unsubscribe: (() => void) | undefined
  return {
    name: 'attitude',
    start() {
      if (!bus) {
        error('attitude: no NMEA 2000 node')
        return
      }
      unsubscribe = follow(app, 'navigation.attitude', (u) => {
        try {
          sender.update(u)
        } catch (e) {
          error(`attitude: ${String(e)}`)
        }
      })
      if (!unsubscribe) error('attitude: no Signal K stream for navigation.attitude')
      else log('attitude: navigation.attitude → 127257 from the pilot')
    },
    stop() {
      unsubscribe?.()
      unsubscribe = undefined
    }
  }
}

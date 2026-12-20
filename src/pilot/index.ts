// Pilot control: the Axiom's pilot keys control pypilot. The Bridge speaks
// Raymarine on the bus; PypilotPilot talks to pypilot.

import type { Context, Module } from '../module.js'
import { HullType } from '../n2k/raymarine.js'
import { heading, rudder, type Values } from './boat.js'
import { Bridge, type Navigation } from './bridge.js'
import { PypilotPilot } from './pypilot.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

export function navigation(app: any, pypilot: Values): Navigation {
  const num = (path: string): number | undefined => {
    const v = app.getSelfPath(path)
    return typeof v === 'number' ? v : undefined
  }
  const position = (path: string): { latitude: number; longitude: number } | undefined => {
    const p = app.getSelfPath(path)?.value
    return p && typeof p.latitude === 'number' && typeof p.longitude === 'number' ? p : undefined
  }
  // The Course API's own record. The data model can keep the plotter's last
  // position after the destination was cleared: the source priorities drop
  // the server's word for it (19 Dec 2026).
  let course: any
  const destination = (): { latitude: number; longitude: number } | undefined => {
    const p = course ? course.nextPoint?.position : app.getSelfPath('navigation.courseGreatCircle.nextPoint.position')?.value
    return p && typeof p.latitude === 'number' && typeof p.longitude === 'number' ? p : undefined
  }
  const refresh = async (): Promise<void> => {
    if (typeof app.getCourse !== 'function') return
    try {
      course = await app.getCourse()
    } catch {
      course = undefined // the data model then
    }
  }
  // metres north and east from the boat to the waypoint
  const toPoint = (): { north: number; east: number } | undefined => {
    const a = position('navigation.position')
    const b = destination()
    if (!a || !b) return undefined
    const R = 6371000 * (Math.PI / 180)
    const dLon = ((((b.longitude - a.longitude + 180) % 360) + 360) % 360) - 180
    return { north: (b.latitude - a.latitude) * R, east: dLon * R * Math.cos(((a.latitude + b.latitude) / 2) * (Math.PI / 180)) }
  }
  return {
    refresh,
    headingMagnetic: () => heading(pypilot),
    variation: () => num('navigation.magneticVariation.value'),
    windAngleApparent: () => num('environment.wind.angleApparent.value'),
    rudderAngle: () => rudder(pypilot),
    windAngleTrue: () => num('environment.wind.angleTrueWater.value') ?? num('environment.wind.angleTrueGround.value'),
    hasDestination: () => {
      if (!course && app.getSelfPath('navigation.courseGreatCircle.nextPoint.position') === undefined) return undefined
      return destination() !== undefined
    },
    nextPoint: () => {
      const p = destination()
      return p ? `${p.latitude.toFixed(6)},${p.longitude.toFixed(6)}` : undefined
    },
    pointDistance: () => {
      const d = toPoint()
      return d && Math.hypot(d.north, d.east)
    },
    pointBehind: () => {
      const d = toPoint()
      const track = num('navigation.course.calcValues.bearingTrackTrue.value')
      return d && track !== undefined ? d.north * Math.cos(track) + d.east * Math.sin(track) < 0 : undefined
    },
    // Not a route of Signal K's own (Freeboard), nor another destination set
    // meanwhile.
    plotterStopped: async (point) => {
      if (typeof app.getCourse !== 'function' || typeof app.clearDestination !== 'function') return false
      const c = await app.getCourse()
      const p = c?.nextPoint?.position
      const same = (a: unknown, b: number): boolean => typeof a === 'number' && Math.abs(a - b) < 1e-5
      if (!p || c.activeRoute || !same(p.latitude, point.latitude) || !same(p.longitude, point.longitude)) return false
      await app.clearDestination()
      await refresh()
      return true
    },
    // The server starts the leg at the boat. On a plotter's own route the
    // plotter says where the leg starts, and its word comes back within a
    // second.
    restartLeg: async () => {
      if (typeof app.restartCourse !== 'function') return
      await app.restartCourse()
      const path = 'navigation.course.calcValues.crossTrackError.value'
      for (let i = 0; i < 20 && Math.abs(num(path) ?? 0) > 5; i++) await new Promise((r) => setTimeout(r, 100))
    }
  }
}

// Rudder limit in 127237 when pypilot has not said its rudder range yet.
const DEFAULT_RUDDER_LIMIT = 30 * (Math.PI / 180)

export function pilotModule(ctx: Context): Module {
  const { app, config: c, log, error } = ctx
  const bus = ctx.bus
  if (!bus) throw new Error('pilot control needs the NMEA 2000 bus')
  const conn = ctx.pypilot
  const nav = navigation(app, conn)
  const pilot = new PypilotPilot(conn, { nav, headingMode: c.headingMode, windMode: c.windMode, log })
  const bridge = new Bridge(bus, pilot, nav, {
    // pypilot says per mode; this is for anything else
    targetReference: 'true',
    sendSeatalkModeDatagram: c.sendSeatalkModeDatagram,
    hullType: HullType[c.hullType],
    routeLost: c.routeLost,
    waypointAdvance: c.waypointAdvance,
    offCourse: c.offCourseAlarm > 0 ? { limit: c.offCourseAlarm * (Math.PI / 180), delay: c.offCourseDelay * 1000 } : undefined,
    driveStoppedAlarm: c.driveStoppedAlarm,
    rudderLimit: c.headingTrackControl ? () => pilot.rudderRange() ?? DEFAULT_RUDDER_LIMIT : undefined,
    log,
    error
  })

  return {
    name: 'pilot',
    start() {
      conn.start()
      bridge.start()
    },
    stop() {
      bridge.stop()
      conn.stop()
    },
    handle(msg) {
      bridge.handle(msg)
    },
    status() {
      const s = bridge.currentStatus()
      if (!conn.connected) return `pypilot not connected (${c.pypilotHost}:${c.pypilotPort})`
      return s ? `pypilot ${s.engaged ? `engaged, ${s.mode ?? s.state}` : 'standby'}` : 'pypilot connected'
    }
  }
}

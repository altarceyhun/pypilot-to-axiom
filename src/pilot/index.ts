// Pilot control: the Axiom's pilot keys control pypilot. The Bridge speaks
// Raymarine on the bus; PypilotPilot talks to pypilot.

import type { Context, Module } from '../module.js'
import { HullType } from '../n2k/raymarine.js'
import { Bridge, type Navigation } from './bridge.js'
import { PypilotConnection, PypilotPilot } from './pypilot.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

export function navigation(app: any): Navigation {
  const num = (path: string): number | undefined => {
    const v = app.getSelfPath(path)
    return typeof v === 'number' ? v : undefined
  }
  return {
    headingTrue: () => num('navigation.headingTrue.value'),
    headingMagnetic: () => num('navigation.headingMagnetic.value'),
    variation: () => num('navigation.magneticVariation.value'),
    windAngleApparent: () => num('environment.wind.angleApparent.value'),
    rudderAngle: () => num('steering.rudderAngle.value'),
    windAngleTrue: () => num('environment.wind.angleTrueWater.value') ?? num('environment.wind.angleTrueGround.value'),
    hasDestination: () => {
      const p = app.getSelfPath('navigation.courseGreatCircle.nextPoint.position')
      if (p === undefined) return undefined
      return p?.value != null
    },
    nextPoint: () => {
      const p = app.getSelfPath('navigation.courseGreatCircle.nextPoint.position')?.value
      return p && typeof p.latitude === 'number' && typeof p.longitude === 'number' ? `${p.latitude.toFixed(6)},${p.longitude.toFixed(6)}` : undefined
    }
  }
}

// Rudder limit in 127237 when pypilot has not said its rudder range yet.
const DEFAULT_RUDDER_LIMIT = 30 * (Math.PI / 180)

export function pilotModule(ctx: Context): Module {
  const { app, config: c, log, error } = ctx
  const bus = ctx.bus
  if (!bus) throw new Error('pilot control needs the NMEA 2000 bus')
  const nav = navigation(app)
  const conn = new PypilotConnection(c.pypilotHost, c.pypilotPort, log)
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

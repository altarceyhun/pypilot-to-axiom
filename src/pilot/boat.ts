// What pypilot's own sensors measure, read from the connection to pypilot
// and not from Signal K. Signal K keeps the last value of a sensor that has
// stopped; here it is undefined then.

const DEG = Math.PI / 180
// pypilot sends these several times a second, changed or not. Older than
// this (ms), the sensor or pypilot has stopped.
export const MAX_AGE = 2000

export interface Values {
  // a number pypilot sent at most so many ms ago
  fresh(name: string, maxAgeMs: number): number | undefined
}

// The compass heading, magnetic, radians.
export function heading(p: Values): number | undefined {
  const h = p.fresh('imu.heading_lowpass', MAX_AGE)
  return h === undefined ? undefined : h * DEG
}

// The rudder angle, radians, + to starboard (pypilot's own is + to port).
// pypilot says false without a rudder sensor.
export function rudder(p: Values): number | undefined {
  const r = p.fresh('rudder.angle', MAX_AGE)
  return r === undefined ? undefined : -r * DEG
}

export interface Attitude {
  yaw?: number
  pitch?: number
  roll?: number
}

// Heel and pitch, with the heading as yaw (−π … π); undefined with neither.
export function attitude(p: Values): Attitude | undefined {
  const pitch = p.fresh('imu.pitch', MAX_AGE)
  const roll = p.fresh('imu.roll', MAX_AGE)
  if (pitch === undefined && roll === undefined) return undefined
  const yaw = heading(p)
  return {
    yaw: yaw === undefined ? undefined : yaw > Math.PI ? yaw - 2 * Math.PI : yaw,
    pitch: pitch === undefined ? undefined : pitch * DEG,
    roll: roll === undefined ? undefined : roll * DEG
  }
}

// What the plugin sends on NMEA 2000 is read back by the Signal K server
// like any other device's data (steering.autopilot.state, target, hull
// type, … from can0.204). Those updates are dropped before they reach the
// data model: the plugin's own messages are not news to anyone.

/* eslint-disable @typescript-eslint/no-explicit-any */

// An NMEA 2000 update from the given address: source.src, or the address at
// the end of a $source such as "can0.204".
export function isFromAddress(update: any, address: number | undefined): boolean {
  if (address === undefined || !update || typeof update !== 'object') return false
  const s = update.source
  if (s && typeof s === 'object' && s.src !== undefined) {
    return (s.type === undefined || s.type === 'NMEA2000') && Number(s.src) === address
  }
  const m = typeof update.$source === 'string' ? update.$source.match(/\.(\d{1,3})$/) : null
  return m !== null && Number(m[1]) === address
}

// The delta without the updates from our own address; undefined when
// nothing is left.
export function withoutEcho(delta: any, address: number | undefined): any {
  if (!delta || !Array.isArray(delta.updates)) return delta
  const kept = delta.updates.filter((u: any) => !isFromAddress(u, address))
  if (kept.length === delta.updates.length) return delta
  if (kept.length === 0) return undefined
  return { ...delta, updates: kept }
}

// Registers the guard with the server; the server drops it when the plugin
// stops.
export function guardEcho(app: any, address: () => number | undefined): boolean {
  if (typeof app.registerDeltaInputHandler !== 'function') return false
  app.registerDeltaInputHandler((delta: any, next: (d: any) => void) => {
    const d = withoutEcho(delta, address())
    if (d !== undefined) next(d)
  })
  return true
}

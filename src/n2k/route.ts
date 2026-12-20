// PGN 129285 as the plotter sends it: the waypoints it left, steers to and
// takes next.

export const ROUTE_LIST = 129285

export interface Position {
  latitude: number
  longitude: number
}

const NO_ID = 0xffff
const NO_POSITION = 0x7fffffff

// The waypoint steered to; 'empty' when the list says there is no route (an
// Axiom sends that on Stop Navigation); undefined when neither can be read.
export function decodeRouteList(data: Uint8Array): Position | 'empty' | undefined {
  const d = new DataView(data.buffer, data.byteOffset, data.byteLength)
  try {
    const start = d.getUint16(0, true)
    const items = d.getUint16(2, true)
    // start, items, database and route ids, flags; the route's name; one
    // reserved byte. A text starts with its length, counting itself.
    let i = 9
    i += d.getUint8(i) + 1
    const points: (Position | undefined)[] = []
    for (let n = 0; n < items; n++) {
      i += 2
      i += d.getUint8(i)
      const latitude = d.getInt32(i, true)
      const longitude = d.getInt32(i + 4, true)
      i += 8
      points.push(latitude === NO_POSITION || longitude === NO_POSITION ? undefined : { latitude: latitude / 1e7, longitude: longitude / 1e7 })
    }
    if (start === NO_ID && points.length > 0 && points.every((p) => p === undefined)) return 'empty'
    return points[1]
  } catch {
    return undefined // cut short
  }
}

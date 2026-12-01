// Forwarding one Signal K value onto NMEA 2000: the rudder, the attitude.
// Each update of the path goes out at most every so many ms, and only from
// a source that is not NMEA 2000 itself, so what the plugin sends and gets
// back into Signal K is never sent again.

export interface Update {
  value: unknown
  // $source of the delta, e.g. "pypilot" or "can0.104"
  source?: string
  // the delta came from NMEA 2000 (it carries a PGN)
  fromN2k?: boolean
}

export interface ForwardOptions<T> {
  send: (value: T) => void
  // the value to send, or undefined to skip this update
  read: (value: unknown) => T | undefined
  // at most one message per this many ms
  intervalMs: number
  // only this $source; empty: any source that is not NMEA 2000
  source?: string
  now?: () => number
}

export class Forwarder<T> {
  private last = -Infinity
  private sent = 0
  private skipped = 0

  constructor(private readonly opts: ForwardOptions<T>) {}

  // One update of the path. Returns whether it was sent.
  update(u: Update): boolean {
    const v = this.opts.read(u.value)
    if (v === undefined) return false
    if (this.opts.source ? u.source !== this.opts.source : u.fromN2k) {
      this.skipped++
      return false
    }
    const now = (this.opts.now ?? Date.now)()
    if (now - this.last < this.opts.intervalMs) return false
    this.last = now
    this.sent++
    this.opts.send(v)
    return true
  }

  counts() {
    return { sent: this.sent, skipped: this.skipped }
  }
}

// A delta's source is NMEA 2000 when it carries a PGN, or is the label of a
// CAN provider with an address (can0.104).
export function isN2kSource(source: { pgn?: unknown; type?: unknown } | undefined, label: string | undefined): boolean {
  if (source?.pgn !== undefined || source?.type === 'NMEA2000') return true
  return label !== undefined && /\.\d{1,3}$/.test(label)
}

export const finite = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

// Follow one self path in Signal K; returns the unsubscribe function, or
// undefined when the server has no stream for it.
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
export function follow(app: any, path: string, onUpdate: (u: Update) => void): (() => void) | undefined {
  const bus = app.streambundle?.getSelfBus?.(path)
  if (!bus) return undefined
  /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
  return bus.onValue((d: any) => onUpdate({ value: d.value, source: d.$source, fromN2k: isN2kSource(d.source, d.$source) }))
}

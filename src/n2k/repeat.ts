// Sends a value every so many ms while there is one: the heading, the
// rudder, the attitude. Nothing goes out while it is not known, so a sensor
// that has stopped is missed on the Axiom instead of showing an old value.

export interface RepeatOptions<T> {
  intervalMs: number
  read: () => T | undefined
  send: (value: T) => void
  error: (msg: string) => void
}

export class Repeater<T> {
  private timer: NodeJS.Timeout | undefined
  // whether the last turn had a value to send
  active = false

  constructor(private readonly opts: RepeatOptions<T>) {}

  start(): void {
    this.stop()
    this.timer = setInterval(() => this.turn(), this.opts.intervalMs)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    this.active = false
  }

  private turn(): void {
    try {
      const v = this.opts.read()
      this.active = v !== undefined
      if (v !== undefined) this.opts.send(v)
    } catch (e) {
      this.opts.error(String(e))
    }
  }
}

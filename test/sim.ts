// A pretend pilot for the tests: it answers the bridge like pypilot would,
// so the recorded Axiom sessions can be played against it. Nothing leaves
// the process.

import type { Navigation, Pilot, PilotStatus } from '../src/pilot/bridge.js'
import { wrapPi } from '../src/pilot/bridge.js'

const DEG = Math.PI / 180
const TWO_PI = 2 * Math.PI

export class SimulatedPilot implements Pilot {
  private state: PilotStatus = { state: 'standby', engaged: false, target: null }

  constructor(
    private readonly nav: Navigation,
    private readonly log: (msg: string) => void = () => {},
    // wind mode holds the apparent (default) or the true wind angle
    private readonly windReference: 'apparent' | 'true' = 'apparent'
  ) {}

  // The target is reported true.
  private headingTrue(): number | null {
    const t = this.nav.headingTrue?.()
    if (t !== undefined) return t
    const m = this.nav.headingMagnetic()
    return m === undefined ? null : m + (this.nav.variation() ?? 0)
  }

  async status(): Promise<PilotStatus> {
    return { ...this.state }
  }

  async setState(state: string): Promise<void> {
    if (state === 'wind') {
      const angle = this.windReference === 'true' ? this.nav.windAngleTrue?.() : this.nav.windAngleApparent()
      this.state = { state, engaged: true, target: angle ?? null, windReference: this.windReference }
    } else if (state === 'auto' || state === 'route') {
      this.state = { state, engaged: true, target: this.headingTrue() }
    } else {
      throw new Error(`simulated pilot: unknown state ${state}`)
    }
    this.log(`simulated pilot: ${state}, target ${this.degrees()}`)
  }

  async disengage(): Promise<void> {
    this.state = { state: 'standby', engaged: false, target: null }
    this.log('simulated pilot: standby')
  }

  // Whole degrees, floored, as signalk-autopilot takes an adjustment; + turns
  // to starboard, which in wind mode makes the signed wind angle smaller.
  async adjust(radians: number): Promise<void> {
    const t = this.state.target
    if (!this.state.engaged || t === null) throw new Error('simulated pilot: not engaged')
    const step = Math.floor(radians / DEG) * DEG
    this.state.target =
      this.state.state === 'wind' ? wrapPi(t - step) : (((t + step) % TWO_PI) + TWO_PI) % TWO_PI
    this.log(`simulated pilot: adjust ${Math.round(step / DEG)}°, target ${this.degrees()}`)
  }

  async routeLost(): Promise<void> {
    if (this.state.engaged) await this.setState('auto')
  }

  async tack(direction: 'port' | 'starboard'): Promise<void> {
    this.log(`simulated pilot: tack ${direction} (not simulated)`)
  }

  private degrees(): string {
    return this.state.target === null ? '-' : `${(this.state.target / DEG).toFixed(1)}°`
  }
}

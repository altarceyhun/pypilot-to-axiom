// What the plugin's features share. Each feature (pilot, rudder) is a
// module the plugin starts when its setting is on.

import type { Config } from './config.js'
import type { N2kMessage } from './n2k/n2k.js'
import type { CanBus } from './n2k/canbus.js'
import type { PypilotConnection } from './pilot/pypilot.js'

export interface Context {
  /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
  app: any
  config: Config
  // the plugin's own NMEA 2000 node, when a module needs one
  bus?: CanBus
  // the one connection to pypilot, opened and closed by the pilot module
  pypilot: PypilotConnection
  log: (msg: string) => void
  error: (msg: string) => void
}

export interface Module {
  readonly name: string
  start(): void
  stop(): void
  // a message from the bus, for modules that listen to it
  handle?(msg: N2kMessage): void
  // a few words for the plugin status line
  status?(): string
}

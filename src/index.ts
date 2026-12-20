// pypilot-to-axiom: a Raymarine Axiom controls pypilot. The plugin owns one
// NMEA 2000 node, which claims as a Raymarine course computer, and starts
// the modules turned on in its settings; each module is in a folder of its
// own. SeaTalk1 pilot heads (ST6002 …) are
// pypilot-to-st6002's.

import { ConfigSchema, groupConfig, needsRegrouping, readConfig, type Config } from './config.js'
import type { Context, Module } from './module.js'
import { CanBus, EV1_SOFTWARE } from './n2k/canbus.js'
import { guardEcho } from './n2k/echo.js'
import { pilotModule } from './pilot/index.js'
import { PypilotConnection } from './pilot/pypilot.js'
import { rudderModule } from './rudder/index.js'
import { attitudeModule } from './attitude/index.js'
import { headingModule } from './heading/index.js'

export { ConfigSchema, type Config } from './config.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

export default function plugin(app: any) {
  let bus: CanBus | undefined
  let modules: Module[] = []
  let statusTimer: NodeJS.Timeout | undefined

  return {
    id: 'pypilot-to-axiom',
    name: 'pypilot to Axiom (experimental)',
    description:
      'EXPERIMENTAL: a Raymarine Axiom controls pypilot and shows the rudder angle. Test at anchor first.',
    schema: () => ConfigSchema,

    start(config: unknown) {
      const c: Config = readConfig(config)
      // A configuration from an older version is saved again in the
      // current groups, so the Admin UI shows the settings in use.
      if (needsRegrouping(config) && typeof app.savePluginOptions === 'function') {
        app.savePluginOptions(groupConfig(c), (err: unknown) => {
          if (err) app.error(`saving the settings in groups: ${String(err)}`)
          else app.debug('settings saved in groups')
        })
      }
      const log = (m: string) => app.debug(m)
      const error = (m: string) => app.error(m)
      const b = (bus = new CanBus(
        {
          canInterface: c.canInterface,
          preferredAddress: c.preferredAddress,
          uniqueNumber: c.uniqueNumber,
          modelId: c.deviceName?.trim() || 'pypilot',
          softwareVersion: EV1_SOFTWARE,
          serial: String(c.uniqueNumber),
          log,
          error
        },
        (msg) => {
          for (const m of modules) m.handle?.(msg)
        }
      ))
      // our own messages, read back by the server from NMEA 2000, stay out
      // of Signal K
      guardEcho(app, () => b.address())
      const ctx: Context = { app, config: c, bus: b, pypilot: new PypilotConnection(c.pypilotHost, c.pypilotPort, log), log, error }
      modules = [pilotModule(ctx), c.rudder ? rudderModule(ctx) : undefined, c.heading ? headingModule(ctx) : undefined, c.attitude ? attitudeModule(ctx) : undefined].filter(
        (m): m is Module => m !== undefined
      )
      try {
        b.start()
      } catch (e) {
        app.setPluginError(String(e))
        return
      }
      for (const m of modules) m.start()
      statusTimer = setInterval(() => {
        const addr = b.address()
        const parts = [addr === undefined ? 'claiming address' : `address ${addr}`, ...modules.map((m) => m.status?.() ?? '')].filter(Boolean)
        app.setPluginStatus(parts.join(', '))
      }, 2000)
    },

    stop() {
      if (statusTimer) clearInterval(statusTimer)
      statusTimer = undefined
      for (const m of modules) m.stop()
      modules = []
      bus?.stop()
      bus = undefined
    }
  }
}

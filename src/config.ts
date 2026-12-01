// The plugin's settings, grouped for the Admin UI. The plugin works on one
// flat object (Config); readConfig() takes the groups, and also a flat or
// older configuration.

import { Type, type Static } from 'typebox'

// A fixed set of strings, as `enum`: the Admin UI's form draws that as a
// drop-down, while a union of literals (anyOf/const) comes out as a text box.
function choice<const T extends readonly string[]>(values: T, opts: Record<string, unknown>) {
  return Type.Unsafe<T[number]>({ type: 'string', enum: [...values], ...opts })
}

// Shown above the settings in the Admin UI.
export const BEST_PRACTICE = [
  'This plugin lets a Raymarine Axiom plotter (or a p70s pilot head) control pypilot. It talks to pypilot directly.',
  'Using it together with pypilot-to-st6002 (for an ST6002 pilot head):',
  '1. Both plugins can run at the same time. This one is for the Axiom / p70s, pypilot-to-st6002 is for the ST6002.',
  '2. Each plugin needs its own NMEA 2000 address and unique number. Keep the defaults: 204 / 1851204 here, 205 / 1851205 in pypilot-to-st6002. Never give both the same value.',
  '3. Enter the same pypilot address (IP and port) in both plugins.',
  '4. Choose the same "Auto key" and "Wind key" modes in both plugins, so every head does the same thing.',
  '5. Only this plugin sends the rudder angle and handles a lost Go-To. Do not look for these settings in pypilot-to-st6002.',
  '6. Turn off signalk-raymarine-pilot-bridge and signalk-rudder-n2k: they do the same job and would get in the way.',
  '7. Try every key at anchor first, and keep another way to stop the pilot within reach.'
].join('\n')

// pypilot

const pypilotHost = Type.String({
  title: 'pypilot address',
  description: 'IP address or name of the computer pypilot runs on. "localhost" if it runs on this one.',
  default: 'localhost'
})

const pypilotPort = Type.Number({
  title: 'pypilot port',
  description: 'pypilot listens on 23322. Change it only if you changed it in pypilot.',
  default: 23322,
  minimum: 1,
  maximum: 65535
})

// Keys

const headingMode = choice(['compass', 'gps', 'keep'] as const, {
  title: 'Auto key: pypilot mode',
  description:
    'What pypilot holds when you press Auto (Steer to heading). compass: the compass heading (the usual choice). gps: the course over ground (does nothing useful at anchor). keep: stay in compass or gps, whichever pypilot is in now.',
  default: 'compass'
})

const windMode = choice(['apparent', 'true', 'keep'] as const, {
  title: 'Wind key: pypilot mode',
  description:
    'What pypilot holds when you press Wind (Steer to wind). apparent: the apparent wind angle (pypilot "wind"). true: the true wind angle (pypilot "true wind"). keep: stay in whichever of the two pypilot is in now.',
  default: 'apparent'
})

const routeLost = choice(['heading', 'off'] as const, {
  title: 'When a Go-To is stopped while pypilot follows it',
  description:
    'heading: pypilot goes back to the Auto key mode and holds the heading the boat has now (recommended). off: do nothing; pypilot then keeps the last bearing.',
  default: 'heading'
})

// NMEA 2000

const canInterface = Type.String({ title: 'CAN interface', description: 'The NMEA 2000 connection of this computer.', default: 'can0' })

const preferredAddress = Type.Number({
  title: 'NMEA 2000 address',
  description: 'The address this plugin uses on NMEA 2000. Keep 204, and do not use the same address as pypilot-to-st6002.',
  default: 204,
  minimum: 0,
  maximum: 251
})

const uniqueNumber = Type.Number({
  title: 'Unique number',
  description: 'Identifies this plugin on NMEA 2000; the Axiom remembers its pilot by it. Do not change it once set.',
  default: 1851204,
  minimum: 0,
  maximum: 2097151
})

const deviceName = Type.Optional(
  Type.String({
    title: 'Pilot name on the Axiom',
    description: 'The name the Axiom shows in its device list (at most 32 characters). Empty: "pypilot".'
  })
)

const hullType = choice(['sail', 'sailSlowTurn', 'sailCatamaran', 'power', 'powerSlowTurn', 'powerFastTurn'] as const, {
  title: 'Boat type',
  description: 'The Axiom offers Steer to wind only for a sailing boat.',
  default: 'sail'
})

const sendSeatalkModeDatagram = Type.Boolean({
  title: 'Tell SeaTalk1 instruments whether the pilot is engaged',
  description: 'Leave it on. Turn it off only if an old SeaTalk1 instrument behaves strangely.',
  default: true
})

// Extra data for the Axiom

const attitude = Type.Boolean({
  title: 'Send heel and pitch',
  description: 'pypilot measures heel and pitch; the Axiom can show them.',
  default: true
})

const attitudeInterval = Type.Number({
  title: 'Heel and pitch: send at most every (ms)',
  default: 200,
  minimum: 50,
  maximum: 5000
})

const headingTrackControl = Type.Boolean({
  title: 'Send the steering status',
  description:
    "Once a second: the pilot mode, the heading to steer and how far the rudder can go (read from pypilot's rudder range). The Axiom uses it for its rudder bar.",
  default: true
})

// Rudder

const rudder = Type.Boolean({
  title: 'Send the rudder angle',
  description: 'The rudder angle from Signal K goes to NMEA 2000, so the Axiom can show it. Turn off signalk-rudder-n2k if you use this.',
  default: false
})

const rudderInstance = Type.Number({
  title: 'Rudder number',
  description: '0 for the only (or main) rudder.',
  default: 0,
  minimum: 0,
  maximum: 252
})

const rudderInterval = Type.Number({
  title: 'Rudder angle: send at most every (ms)',
  default: 200,
  minimum: 50,
  maximum: 5000
})

const rudderInvert = Type.Boolean({
  title: 'Rudder angle the wrong way round',
  description: 'Turn on if the Axiom shows the rudder to port when it is to starboard.',
  default: false
})

const rudderSource = Type.Optional(
  Type.String({
    title: 'Rudder angle only from',
    description: 'A Signal K source name, e.g. pypilot. Empty: any source that is not NMEA 2000.'
  })
)

// Every setting, flat, as the plugin uses them.
export const FlatSchema = Type.Object({
  pypilotHost,
  pypilotPort,
  headingMode,
  windMode,
  routeLost,
  canInterface,
  preferredAddress,
  uniqueNumber,
  deviceName,
  hullType,
  sendSeatalkModeDatagram,
  attitude,
  attitudeInterval,
  headingTrackControl,
  rudder,
  rudderInstance,
  rudderInterval,
  rudderInvert,
  rudderSource
})
export type Config = Static<typeof FlatSchema>

export const GROUPS = {
  pypilot: ['pypilotHost', 'pypilotPort'],
  keys: ['headingMode', 'windMode', 'routeLost'],
  nmea2000: ['canInterface', 'preferredAddress', 'uniqueNumber', 'deviceName', 'hullType', 'sendSeatalkModeDatagram'],
  extras: ['attitude', 'attitudeInterval', 'headingTrackControl'],
  rudder: ['rudder', 'rudderInstance', 'rudderInterval', 'rudderInvert', 'rudderSource']
} as const

// What the Admin UI shows: the settings in groups.
export const ConfigSchema = Type.Object(
  {
    pypilot: Type.Object({ pypilotHost, pypilotPort }, { title: 'pypilot' }),
    keys: Type.Object({ headingMode, windMode, routeLost }, { title: 'Pilot keys: what pypilot does' }),
    nmea2000: Type.Object(
      { canInterface, preferredAddress, uniqueNumber, deviceName, hullType, sendSeatalkModeDatagram },
      { title: 'NMEA 2000' }
    ),
    extras: Type.Object({ attitude, attitudeInterval, headingTrackControl }, { title: 'Extra data for the Axiom' }),
    rudder: Type.Object({ rudder, rudderInstance, rudderInterval, rudderInvert, rudderSource }, { title: 'Rudder angle' })
  },
  { description: BEST_PRACTICE }
)

export const defaults: Config = {
  pypilotHost: 'localhost',
  pypilotPort: 23322,
  headingMode: 'compass',
  windMode: 'apparent',
  routeLost: 'heading',
  canInterface: 'can0',
  preferredAddress: 204,
  uniqueNumber: 1851204,
  deviceName: '',
  hullType: 'sail',
  sendSeatalkModeDatagram: true,
  attitude: true,
  attitudeInterval: 200,
  headingTrackControl: true,
  rudder: false,
  rudderInstance: 0,
  rudderInterval: 200,
  rudderInvert: false,
  rudderSource: ''
}

const KEYS = new Set(Object.keys(defaults))

// The saved configuration over the defaults: the groups, a flat one, or
// one from an older version with other group names. Settings the plugin no
// longer has are left out.
export function readConfig(saved: unknown): Config {
  const out: Record<string, unknown> = { ...defaults }
  const take = (o: unknown) => {
    if (!o || typeof o !== 'object') return
    for (const [k, v] of Object.entries(o)) if (KEYS.has(k) && v !== undefined) out[k] = v
  }
  take(saved)
  if (saved && typeof saved === 'object') {
    for (const v of Object.values(saved)) if (v && typeof v === 'object' && !Array.isArray(v)) take(v)
  }
  return out as Config
}

// Whether a saved configuration is not in the current groups (flat, or
// from an older version), so it should be saved again.
export function needsRegrouping(saved: unknown): boolean {
  if (!saved || typeof saved !== 'object') return false
  const keys = Object.keys(saved)
  return keys.length > 0 && keys.some((k) => !(k in GROUPS))
}

// A flat configuration in groups, as the Admin UI saves it.
export function groupConfig(c: Partial<Config>): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {}
  for (const [g, keys] of Object.entries(GROUPS)) {
    out[g] = {}
    for (const k of keys) if (k in c) out[g][k] = (c as Record<string, unknown>)[k]
  }
  return out
}

// The Axiom's pilot set-up page. The Axiom builds the page from what the
// course computer tells it (recorded from an EV-1 on 5 Dec 2026):
//
// - a catalog (126720 proprietary id 0x6b): which settings each page holds,
//   and for a setting with choices, the choices;
// - each setting (proprietary id 0x6c): current value, maximum, minimum and
//   default, so the Axiom can draw the control;
// - a write (a group function Command for 126720, id 0x6c) changes one
//   setting; the course computer acknowledges it and answers with the new
//   value.
//
// Only the rudder limit is offered (pypilot's rudder.range, over its TCP
// port): the other settings the plugin could carry out did nothing useful on
// the Axiom (6 Dec 2026). Settings the Axiom only polls (the
// pilot page asks for some all the time) are answered with the EV-1's values
// so the Axiom does not wait for them.

import type { OutMessage } from '../n2k/n2k.js'
import { HullType, PGN, RAYMARINE } from '../n2k/raymarine.js'

export const SETUP_CATALOG = 0x6b
export const SETUP_PARAMETER = 0x6c

// Every setting id is followed by this byte, in the catalog and in a value.
const PARAM = 0x50
// …and every page number by this one.
const PAGE = 0x28
// A hull type choice is sent as the value with this byte after it.
const HULL_TAG = 0x52

const DEG = Math.PI / 180

export const SettingId = {
  rudderLimit: 0x02,
  autoTurnAngle: 0x11,
  hullType: 0x16
} as const

// What the setup page reads and writes.
export interface SetupHost {
  hullType(): number
  // a pypilot value, undefined while pypilot has not sent it
  setting(name: string): number | undefined
  // throws when pypilot is not connected
  set(name: string, value: number): void
}

type Kind = 'hull' | 'angle'

interface Setting {
  id: number
  kind: Kind
  // min, max and default as the Axiom is told; radians for angles
  min: number
  max: number
  def: number
  read(host: SetupHost): number | undefined
  // none: answered, but not on the page and not written
  write?(host: SetupHost, value: number): void
}

// pypilot works in degrees; the Axiom in 0.0001 rad.
function pypilotAngle(name: string, min: number, max: number): Pick<Setting, 'read' | 'write'> {
  return {
    read: (host) => {
      const deg = host.setting(name)
      return deg === undefined ? undefined : deg * DEG
    },
    write: (host, rad) => {
      const deg = Math.round((rad / DEG) * 10) / 10
      host.set(name, Math.min(max, Math.max(min, deg)))
    }
  }
}

const SETTINGS: Setting[] = [
  {
    // the plugin's Boat type: the Axiom offers the Wind mode for a sailing
    // hull only, and "Automatically turn to next waypoint" for a power one
    id: SettingId.hullType,
    kind: 'hull',
    min: 0,
    max: 0xff,
    def: HullType.power,
    read: (host) => host.hullType()
  },
  {
    // "Auto turn angle" on the Axiom (seen 6 Dec 2026): pypilot
    // ap.tack.angle. The EV-1 has 90° by default, 10…125°.
    id: SettingId.autoTurnAngle,
    kind: 'angle',
    min: 10 * DEG,
    max: 180 * DEG,
    def: 100 * DEG,
    read: pypilotAngle('ap.tack.angle', 10, 180).read
  },
  {
    // pypilot rudder.range, 10…100°
    id: SettingId.rudderLimit,
    kind: 'angle',
    min: 10 * DEG,
    max: 100 * DEG,
    def: 30 * DEG,
    ...pypilotAngle('rudder.range', 10, 100)
  }
]

const BY_ID = new Map(SETTINGS.map((s) => [s.id, s]))

// Pages of the set-up page, as the catalog lists them.
const PAGES: Record<number, number[]> = {
  1: [SettingId.rudderLimit],
  2: [],
  3: [],
  4: []
}

// Catalog header (page 0) exactly as the EV-1 sent it; its meaning past the
// page count (4) is not known.
const CATALOG_HEADER = [0x00, 0x00, 0x04, 0x09, 0x00, 0x05, 0x00, 0x02, 0x50, 0x06, 0x00]

// Hull type choices in the EV-1's order.
const HULL_CHOICES = [HullType.power, HullType.powerSlowTurn, HullType.powerFastTurn, HullType.sail, HullType.sailSlowTurn, HullType.sailCatamaran]

// Every other setting the Axiom asks for when its set-up page opens (it
// asks for all of them at once and shows the page only when all have
// answered), and those it polls, answered with the EV-1's values
// as recorded before the calibration lock was opened: id, 0x50, value,
// maximum, minimum, default. Writes to them are refused.
const hexBytes = (s: string): number[] => s.split(' ').map((b) => parseInt(b, 16))
const POLLED: Record<number, number[]> = Object.fromEntries(
  [
    '03 50 07 00 09 00 01 00 03 00',
    // rudder offset, 0 here: pypilot has none to show
    '04 50 00 00 23 06 dd f9 00 00',
    '06 50 00 01 00 00',
    '08 50 9c 01 0f 0c ce 00 9c 01',
    '0b 50 00 00 01 00 00 00 00 00',
    '0c 50 01 01 00 00',
    // polled five times a second while the pilot page is open
    '0f 50 01 01 00 01',
    '10 50 05 00 09 00 01 00 05 00',
    '14 50 01 01 00 00',
    // compass offset: not offered. The Axiom keeps it within ±10° itself
    // whatever it is told (+1 on pypilot's 160° came as 10°, 5 Dec 2026),
    // so a pypilot offset cannot be shown or changed from there.
    '15 50 00 00 d1 06 2f f9 00 00',
    // drive type
    '17 50 03 51 13 51 00 51 00 51',
    // response level
    '19 50 02 00 03 00 01 00 02 00',
    // Max Compass Deviation
    '1a 50 de 01 de 01 de 01 ff 7f',
    '1b 50 36 00 e8 03 0a 00 64 00',
    '1d 50 00 00 3f 00 00 00 00 00',
    '21 50 00 01 00 00',
    '22 50 00 03 00 00',
    // Compass Linearisation Progress
    '23 50 64 64 64 00',
    '24 50 00 00 7f 00 00 00 00 00',
    // calibration lock: on, as the EV-1 starts
    '12 50 01 01 00 01',
    '25 50 01 01 00 00',
    // Settings > Autopilot: Automatically turn to next waypoint (shown for
    // a power hull only), Auto. turn warning time
    '26 50 00 01 00 00',
    '27 50 0a 3c 05 0a'
  ].map((r) => {
    const b = hexBytes(r)
    return [b[0], b]
  })
)

const DRIVE_TYPE = 0x17
const DRIVE_CHOICES = hexBytes('0e 00 51 01 51 03 51 04 51 05 51 09 51 0a 51 0c 51 0d 51 0e 51 0f 51 10 51 11 51 12 51')

const le16 = (v: number): number[] => [v & 0xff, (v >> 8) & 0xff]

function encode(kind: Kind, v: number): number[] {
  switch (kind) {
    case 'hull':
      return [v & 0xff, HULL_TAG]
    case 'angle':
      return le16(Math.round(v * 10000))
  }
}

function decode(kind: Kind, bytes: number[]): number | undefined {
  switch (kind) {
    case 'hull':
      return bytes.length >= 1 ? bytes[0] : undefined
    case 'angle':
      return bytes.length >= 2 ? (bytes[0] | (bytes[1] << 8)) / 10000 : undefined
  }
}

const NA = [0xff, 0xff]

export type WriteResult = 'ok' | 'jump' | 'unknown' | 'invalid' | 'unavailable'

// largest change one write may make to an angle
const MAX_STEP = 2 * DEG

export class PilotSetup {
  // What a write asked for, shown until pypilot reports it (it answers within
  // a second).
  private written = new Map<number, { value: number; until: number }>()

  constructor(private readonly host: SetupHost) {}

  private reply(dst: number, body: number[]): OutMessage {
    return { pgn: PGN.seatalk, dst, prio: 7, data: [...RAYMARINE, ...body] }
  }

  // Answer a catalog request: field 5 is the page (with 0x28) or a setting
  // with choices (with 0x50).
  catalog(request: number[], dst: number): OutMessage | undefined {
    const [what, tag] = request
    if (what === 0 && tag === 0) return this.reply(dst, [SETUP_CATALOG, ...CATALOG_HEADER])
    if (tag === PAGE && PAGES[what]) {
      const ids = PAGES[what]
      return this.reply(dst, [SETUP_CATALOG, what, PAGE, ids.length, ...ids.flatMap((id) => [id, PARAM])])
    }
    // drive type choices, as the EV-1 lists them; the setting itself is not
    // carried out
    if (tag === PARAM && what === DRIVE_TYPE) return this.reply(dst, [SETUP_CATALOG, what, PARAM, ...DRIVE_CHOICES])
    if (tag === PARAM && what === SettingId.hullType) {
      return this.reply(dst, [SETUP_CATALOG, what, PARAM, HULL_CHOICES.length, ...HULL_CHOICES.flatMap((h) => [h, HULL_TAG])])
    }
    return undefined
  }

  private current(s: Setting, now: number): number | undefined {
    const w = this.written.get(s.id)
    if (w && now < w.until) return w.value
    return s.read(this.host)
  }

  // Answer a setting request: id, 0x50, current, maximum, minimum, default.
  parameter(id: number, dst: number, now = Date.now()): OutMessage | undefined {
    const s = BY_ID.get(id)
    if (!s) {
      const polled = POLLED[id]
      return polled ? this.reply(dst, [SETUP_PARAMETER, ...polled]) : undefined
    }
    const cur = this.current(s, now)
    // the EV-1 sends no maximum for the hull type
    const max = s.kind === 'hull' ? NA : encode(s.kind, s.max)
    return this.reply(dst, [
      SETUP_PARAMETER,
      id,
      PARAM,
      ...(cur === undefined ? NA : encode(s.kind, cur)),
      ...max,
      ...encode(s.kind, s.min),
      ...encode(s.kind, s.def)
    ])
  }

  // A write: field 5 of the command is id, 0x50, 0x06 (field 6) and the value.
  write(body: number[], now = Date.now()): { id: number | undefined; result: WriteResult } {
    const [id, param, field] = body
    const s = id === undefined ? undefined : BY_ID.get(id)
    if (!s?.write || param !== PARAM || field !== 0x06) return { id, result: 'unknown' }
    const value = decode(s.kind, body.slice(3))
    if (value === undefined || value < s.min - 1e-4 || value > s.max + 1e-4) return { id, result: 'invalid' }
    if (s.kind === 'hull' && !HULL_CHOICES.includes(value as (typeof HULL_CHOICES)[number])) return { id, result: 'invalid' }
    // The Axiom steps an angle by 1° but keeps it within limits of its own:
    // +1 on a compass offset of 160° came as 10° (5 Dec 2026), which would
    // have turned pypilot's heading by 150°. A write that is not a small
    // step from the value shown is refused.
    if (s.kind === 'angle') {
      const shown = this.current(s, now)
      if (shown === undefined) return { id, result: 'unavailable' }
      if (Math.abs(value - shown) > MAX_STEP) return { id, result: 'jump' }
    }
    try {
      s.write(this.host, value)
    } catch {
      return { id, result: 'unavailable' }
    }
    this.written.set(s.id, { value, until: now + 3000 })
    return { id, result: 'ok' }
  }
}

export function settingName(id: number | undefined): string {
  const e = Object.entries(SettingId).find(([, v]) => v === id)
  return e ? e[0] : `0x${(id ?? 0).toString(16)}`
}

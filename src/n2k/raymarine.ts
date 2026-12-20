// Raymarine (SeaTalkNG) pilot messages, built and read byte for byte.
// Every layout here is checked against a recording of a real EV-1 course
// computer and its control head (canboat sample raymarine-ev1.raw) in the
// tests.

import type { OutMessage } from './n2k.js'

// Manufacturer 1851 (Raymarine), reserved bits set, industry 4 (marine).
export const RAYMARINE = [0x3b, 0x9f] as const

export const PGN = {
  groupFunction: 126208,
  seatalk: 126720,
  pilotMode: 65379,
  pilotHeading: 65359,
  lockedHeading: 65360,
  windDatum: 65345,
  alarm: 65288,
  silenceAlarm: 65361,
  headingTrackControl: 127237
} as const

// Pilot mode word of PGN 65379 (canboat SEATALK_PILOT_MODE_16).
export const PilotMode = {
  standby: 0x0000,
  auto: 0x0040,
  wind: 0x0100,
  track: 0x0180,
  trackEngaged: 0x0181,
  // the Axiom asks for it when its pilot set-up page opens (EV-1, 5 Dec 2026)
  setup: 0x0060,
  unchanged: 0xffff
} as const

// Sub-modes of a 65379 command with the mode unchanged: the Axiom's Tack to
// port sends 3 (recorded at anchor on 27 Nov 2026), Tack to starboard is
// taken to be 4. The EV-1 reports Track with sub-mode 0x11 while it waits
// for a waypoint advance to be confirmed (5 Dec 2026).
export const SubMode = { tackPort: 3, tackStarboard: 4, waypointConfirm: 0x11 } as const

const ANGLE_NA = 0xffff

// Unsigned angle in 0.0001 rad, 0xffff when unknown.
export function encodeAngle(rad: number | undefined | null): number {
  if (rad === undefined || rad === null || !Number.isFinite(rad)) return ANGLE_NA
  const twoPi = 2 * Math.PI
  const v = Math.round((((rad % twoPi) + twoPi) % twoPi) * 10000)
  return v >= 62832 ? 0 : v
}

export function decodeAngle(v: number): number | undefined {
  return v === ANGLE_NA ? undefined : v / 10000
}

const lo = (v: number): number => v & 0xff
const hi = (v: number): number => (v >> 8) & 0xff

export function pilotModeMessage(mode: number, subMode = 0, data = 2): OutMessage {
  return {
    pgn: PGN.pilotMode,
    dst: 255,
    prio: 7,
    data: [...RAYMARINE, lo(mode), hi(mode), lo(subMode), hi(subMode), data, 0xff]
  }
}

// The EV-1 fills only the magnetic field; true stays unknown.
export function pilotHeadingMessage(magnetic: number | undefined, trueHeading?: number): OutMessage {
  const t = encodeAngle(trueHeading)
  const m = encodeAngle(magnetic)
  return { pgn: PGN.pilotHeading, dst: 255, prio: 7, data: [...RAYMARINE, 0xff, lo(t), hi(t), lo(m), hi(m), 0xff] }
}

export function lockedHeadingMessage(magnetic: number | undefined, trueHeading?: number): OutMessage {
  const t = encodeAngle(trueHeading)
  const m = encodeAngle(magnetic)
  return { pgn: PGN.lockedHeading, dst: 255, prio: 7, data: [...RAYMARINE, 0xff, lo(t), hi(t), lo(m), hi(m), 0xff] }
}

// Locked wind angle and its rolling average, unsigned: a port angle goes out
// as its starboard equivalent, −30° as 330°.
export function windDatumMessage(datum: number | undefined, rollingAverage: number | undefined): OutMessage {
  const d = encodeAngle(datum)
  const r = encodeAngle(rollingAverage)
  return { pgn: PGN.windDatum, dst: 255, prio: 7, data: [...RAYMARINE, lo(d), hi(d), lo(r), hi(r), 0xff, 0xff] }
}

// SeaTalk1 "device identification", device 5 = course computer.
export function deviceIdentificationMessage(): OutMessage {
  return { pgn: PGN.seatalk, dst: 255, prio: 7, data: [...RAYMARINE, 0xf0, 0x81, 0x90, 0x10, 0x05] }
}

// SeaTalk1 datagram 0xAE as the EV-1 sends it next to 65379: the fourth byte
// is 01 while engaged and 00 in standby in the recording. Its meaning is
// otherwise unknown, so it is sent only when enabled.
export function seatalkModeDatagram(engaged: boolean): OutMessage {
  return {
    pgn: PGN.seatalk,
    dst: 255,
    prio: 7,
    data: [...RAYMARINE, 0xf0, 0x81, 0xae, 0x02, engaged ? 0x01 : 0x00, 0x0c, 0xa5]
  }
}

// ---- Alarms (PGN 65288, 65361) ----

// canboat SEATALK_ALARM_STATUS
export const AlarmStatus = { clear: 0, active: 1, silenced: 2 } as const

// canboat SEATALK_ALARM_GROUP
export const AlarmGroup = { instrument: 0, autopilot: 1 } as const

// canboat SEATALK_ALARM_ID; 29 and 30 seen from an EV-1 (5 Dec 2026)
export const AlarmId = {
  pilotOffCourse: 20,
  pilotWaypointAdvance: 29,
  pilotDriveStopped: 30,
  // not seen from an EV-1 yet
  pilotRouteComplete: 35
} as const

// An alarm as the EV-1 sends it, once a second while it lasts:
// 3b 9f | SID ff | status | id | group | priority 00 00.
export function alarmMessage(id: number, status: number, group: number = AlarmGroup.autopilot): OutMessage {
  return { pgn: PGN.alarm, dst: 255, prio: 7, data: [...RAYMARINE, 0xff, status & 0xff, id & 0xff, group & 0xff, 0x00, 0x00] }
}

// The Axiom silences an alarm with 65361: 3b 9f | id | group | ff ff ff ff.
export function decodeSilenceAlarm(data: Uint8Array): { id: number; group: number } | undefined {
  if (data.length < 4 || data[0] !== RAYMARINE[0] || (data[1] & 0x07) !== (RAYMARINE[1] & 0x07)) return undefined
  return { id: data[2], group: data[3] }
}

// SEATALK_PILOT_HULL_TYPE, as the EV-1 lists the choices (5 Dec 2026)
export const HullType = {
  sail: 0,
  sailSlowTurn: 1,
  sailCatamaran: 2,
  powerSlowTurn: 3,
  powerFastTurn: 5,
  power: 8
} as const

// ---- Group function (PGN 126208) ----

export const FunctionCode = { request: 0, command: 1, acknowledge: 2 } as const

export const PgnErrorCode = {
  acknowledge: 0,
  pgnNotSupported: 1,
  pgnNotAvailable: 2,
  accessDenied: 3,
  notSupported: 4
} as const

// Size in bytes of each field of the target PGN, by canboat field order, as
// it is carried in a group function. Field 1 (manufacturer) takes two bytes,
// field 3 (industry) one.
const FIELD_SIZES: Record<number, Record<number, number>> = {
  [PGN.pilotMode]: { 1: 2, 3: 1, 4: 2, 5: 2, 6: 1 },
  [PGN.lockedHeading]: { 1: 2, 3: 1, 4: 1, 5: 2, 6: 2 },
  [PGN.windDatum]: { 1: 2, 3: 1, 4: 2, 5: 2 },
  [PGN.pilotHeading]: { 1: 2, 3: 1, 4: 1, 5: 2, 6: 2 },
  // proprietary id one byte; field 5 (command and data) takes the rest
  [PGN.seatalk]: { 1: 2, 3: 1, 4: 1 }
}

export interface GroupFunction {
  functionCode: number
  pgn: number
  params: Map<number, number[]>
  // a parameter with an unknown size ends parsing; the rest stays here
  rest: number[]
}

export function decodeGroupFunction(data: Uint8Array): GroupFunction | undefined {
  if (data.length < 4) return undefined
  const functionCode = data[0]
  const pgn = data[1] | (data[2] << 8) | (data[3] << 16)
  let i: number
  if (functionCode === FunctionCode.command) {
    i = 5
  } else if (functionCode === FunctionCode.request) {
    i = 10
  } else {
    return { functionCode, pgn, params: new Map(), rest: Array.from(data.subarray(4)) }
  }
  if (data.length <= i) return undefined
  const count = data[i++]
  const sizes = FIELD_SIZES[pgn] ?? {}
  const params = new Map<number, number[]>()
  for (let n = 0; n < count && i < data.length; n++) {
    const field = data[i++]
    const size = sizes[field]
    if (size === undefined) {
      params.set(field, Array.from(data.subarray(i)))
      return { functionCode, pgn, params, rest: [] }
    }
    params.set(field, Array.from(data.subarray(i, i + size)))
    i += size
  }
  return { functionCode, pgn, params, rest: Array.from(data.subarray(i)) }
}

export function u16(bytes: number[] | undefined): number | undefined {
  if (!bytes || bytes.length < 2) return undefined
  return bytes[0] | (bytes[1] << 8)
}

export function isRaymarine(gf: GroupFunction): boolean {
  const m = gf.params.get(1)
  return !!m && m[0] === RAYMARINE[0] && (m[1] & 0x07) === (RAYMARINE[1] & 0x07)
}

// Data source query (126720 f0 7c). The Axiom asks every Raymarine device;
// one that does not answer is taken for a legacy device, and the Axiom then
// refuses manual data source selection for the whole network. The answer is
// the EV-1's, as recorded; what its fields mean is not known.
export const SOURCE_QUERY = [0xf0, 0x7c] as const
// MDS (multiple data source), 126720 f0 85, as our Axiom runs it with the
// E22158 SeaTalk-STNG converter (recorded on this boat). The Axiom asks
// every Raymarine device with group function Requests, one sub-command
// each; a device that leaves 00 unanswered is listed as not MDS-compliant,
// one that leaves 01 unanswered fails a manual source selection. We answer
// as the converter does; what the fields mean is not known. Sub-commands we
// have no recording of get the 00 answer, which the Axiom takes.
export const MDS_QUERY = [0xf0, 0x85] as const
const MDS_ANSWERS: Record<number, number[]> = {
  0x00: [0x00, 0x00, 0x00, 0x02, 0x00, 0x01],
  // the converter answers 01 00 00 03 02 03 04: three data types it
  // offers (04 is wind); we offer none, or the Axiom lists us as a source
  0x01: [0x01, 0x00, 0x00, 0x00]
}
// 08 07 <type>: the sources this device has of a data type; with none the
// converter answers 08 00 00 <type> ff.
export function mdsQueryReply(dst: number, request: number[]): OutMessage {
  const sub = request[0] === 0x05 ? request[1] : undefined
  const body =
    sub === 0x08 && request.length >= 4 ? [0x08, 0x00, 0x00, request[3], 0xff] : (MDS_ANSWERS[sub ?? 0] ?? MDS_ANSWERS[0x00])
  return { pgn: PGN.seatalk, dst, prio: 7, data: [...RAYMARINE, ...MDS_QUERY, ...body] }
}
// The source the user picked, sent to each device as 126720
// `f0 85 05 00 00 <transaction, 3 bytes> ...`; the converter acknowledges
// with `f0 85 06 00 00 <transaction> 00 00`. A device that does not answer
// makes the Axiom report that it could not be configured.
export function mdsSelectReply(data: Uint8Array, dst: number): OutMessage | undefined {
  if (data.length < 10 || data[0] !== RAYMARINE[0] || data[2] !== MDS_QUERY[0] || data[3] !== MDS_QUERY[1] || data[4] !== 0x05) return undefined
  return { pgn: PGN.seatalk, dst, prio: 7, data: [...RAYMARINE, ...MDS_QUERY, 0x06, 0x00, 0x00, data[7], data[8], data[9], 0x00, 0x00] }
}
// Data source query, 126720 f0 7d <a> <b>: the EV-1 answers with the two
// bytes and 00 01 00 00, as recorded.
export const SOURCE_DETAIL = [0xf0, 0x7d] as const
export function sourceDetailReply(dst: number, a: number, b: number): OutMessage {
  return { pgn: PGN.seatalk, dst, prio: 7, data: [...RAYMARINE, ...SOURCE_DETAIL, a, b, 0x00, 0x01, 0x00, 0x00] }
}
export function sourceQueryReply(dst: number): OutMessage {
  return { pgn: PGN.seatalk, dst, prio: 7, data: [...RAYMARINE, ...SOURCE_QUERY, 0x00, 0x02, 0x06, 0x01, 0x07, 0x01] }
}

// Acknowledge as the EV-1 does: one nibble per parameter, all zero, the
// unused nibble of an odd count set to 0xf.
export function acknowledgeMessage(
  dst: number,
  pgn: number,
  parameterCount: number,
  pgnErrorCode: number = PgnErrorCode.acknowledge,
  parameterError = 0
): OutMessage {
  const nibbles: number[] = []
  for (let n = 0; n < parameterCount; n++) nibbles.push(parameterError & 0x0f)
  if (nibbles.length % 2 === 1) nibbles.push(0x0f)
  const params: number[] = []
  for (let n = 0; n < nibbles.length; n += 2) params.push(nibbles[n] | (nibbles[n + 1] << 4))
  return {
    pgn: PGN.groupFunction,
    dst,
    prio: 3,
    data: [FunctionCode.acknowledge, lo(pgn), hi(pgn), (pgn >> 16) & 0xff, pgnErrorCode & 0x0f, parameterCount, ...params]
  }
}

// ---- Heading/Track Control (PGN 127237) ----

// canboat STEERING_MODE
export const SteeringMode = { mainSteering: 0, headingControl: 4, trackControl: 5 } as const

export interface HeadingTrackControl {
  steeringMode: number
  // rad; magnetic, as the bridge reports headings
  headingToSteer?: number
  vesselHeading?: number
  rudderLimit?: number
}

const u16Angle = (rad: number | undefined): number => {
  if (rad === undefined || !Number.isFinite(rad)) return 0xffff
  const twoPi = 2 * Math.PI
  return Math.round((((rad % twoPi) + twoPi) % twoPi) / 1e-4) & 0xffff
}

// The pilot's steering state as a course computer reports it: steering
// mode, rudder limit controlled turns, magnetic reference, heading to steer
// and the vessel's heading. Limit and override flags "No"; commanded
// rudder, track, off-heading/track limits and turn orders not available.
export function headingTrackControlMessage(h: HeadingTrackControl): OutMessage {
  const le = (v: number) => [v & 0xff, (v >> 8) & 0xff]
  const NA16 = [0xff, 0xff]
  const NA16S = [0xff, 0x7f]
  const data = [
    0x00, // rudder limit, off-heading, off-track exceeded, override: No
    (h.steeringMode & 0x07) | (0 << 3) | (1 << 6), // turn mode: rudder limit controlled; heading reference: magnetic
    0x1f, // reserved, commanded rudder direction: no order
    ...NA16S, // commanded rudder angle
    ...le(u16Angle(h.headingToSteer)),
    ...NA16, // track
    ...le(u16Angle(h.rudderLimit)),
    ...NA16, // off-heading limit
    ...NA16S, // radius of turn order
    ...NA16S, // rate of turn order
    ...NA16S, // off-track limit
    ...le(u16Angle(h.vesselHeading))
  ]
  return { pgn: PGN.headingTrackControl, dst: 255, prio: 2, data }
}

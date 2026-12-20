// The bridge's own place on the NMEA 2000 bus: a second SocketCAN channel
// with its own address claim, opened through the canboatjs that ships with
// the Signal K server. canboatjs pulls in native socketcan bindings, which a
// plugin cannot install itself (app-store installs skip install scripts), so
// the plugin borrows the server's copy. Approach and resolver after
// htool/signalk-navico-autopilot-bridge (MIT).

import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import type { Bus } from '../pilot/bridge.js'
import { FastPacketAssembler, canId, fastPacketFrames, isFastPacket, toActisense, type N2kMessage, type OutMessage, type RawFrame } from './n2k.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

export function resolveCanboat(): any {
  // The server's own copy first: that is the one whose native socketcan
  // module is built. Another plugin may have pulled an older canboatjs into
  // the config directory without its native part (installs skip scripts).
  // The plugin's own tree is the fallback, for tests and development.
  const candidates = [process.argv[1], import.meta.url].filter(Boolean) as string[]
  const errors: string[] = []
  for (const from of candidates) {
    try {
      return createRequire(from)('@canboat/canboatjs')
    } catch (e) {
      errors.push(`${from}: ${String(e)}`)
    }
  }
  throw new Error(`@canboat/canboatjs not found next to the plugin nor in the Signal K server (${errors.join('; ')})`)
}

export interface CanBusOptions {
  canInterface: string
  preferredAddress: number
  uniqueNumber: number
  modelId: string
  softwareVersion: string
  serial: string
  log: (msg: string) => void
  error: (msg: string) => void
}

// Model ID and installation description are strings of at most 32
// characters on the bus.
export const MODEL_ID_MAX = 32

// The product name the EV-1 has; still the model version, so a head that
// looks there sees a Raymarine course computer.
export const EV1_MODEL = 'EV-1 Course Computer'
// The EV-1's own product code (E70096) and software version, as recorded,
// so that a head sees the device a real course computer would be.
export const EV1_PRODUCT_CODE = 29086
export const EV1_SOFTWARE = '3.18 (RSCP V1 L4)'

// Address claim and product information as a Raymarine course computer.
// Manufacturer, class and function stay the EV-1's: the Axiom finds its
// pilot by them. The model ID carries the name of the pilot behind the V2
// API.
export function identity(o: Pick<CanBusOptions, 'uniqueNumber' | 'modelId' | 'softwareVersion' | 'serial'>) {
  return {
    addressClaim: {
      pgn: 60928,
      dst: 255,
      prio: 6,
      fields: {
        uniqueNumber: o.uniqueNumber,
        manufacturerCode: 1851, // Raymarine
        deviceInstanceLower: 0,
        deviceInstanceUpper: 0,
        deviceFunction: 150, // Autopilot
        deviceClass: 40, // Steering and Control surfaces
        systemInstance: 0,
        industryGroup: 4, // Marine
        arbitraryAddressCapable: 1
      }
    },
    productInfo: {
      pgn: 126996,
      dst: 255,
      fields: {
        nmea2000Version: 2.1,
        productCode: EV1_PRODUCT_CODE,
        modelId: o.modelId.slice(0, MODEL_ID_MAX),
        softwareVersionCode: o.softwareVersion,
        modelVersion: EV1_MODEL,
        modelSerialCode: o.serial,
        certificationLevel: 1,
        loadEquivalency: 1
      }
    },
    // Configuration information, which canboatjs sends on request only when
    // it is given one. An Axiom keeps asking for it and leaves the device out
    // of its list until it gets an answer.
    configurationInfo: {
      pgn: 126998,
      dst: 255,
      fields: {
        installationDescription1: o.modelId.slice(0, MODEL_ID_MAX),
        installationDescription2: 'Autopilot V2',
        manufacturerInformation: 'Raymarine'
      }
    }
  }
}

export class CanBus implements Bus {
  private canbus: any
  private readonly emitter = new EventEmitter()
  private readonly assembler = new FastPacketAssembler()
  private parser: any
  private claimed = false
  private fastSeq = 0

  constructor(
    private opts: CanBusOptions,
    private readonly onMessage: (msg: N2kMessage) => void
  ) {}

  start(): void {
    const canboat = resolveCanboat()
    const Canbus = canboat.canbus
    this.parser = new canboat.FromPgn({})
    const app: any = this.emitter
    app.setProviderStatus = (_id: unknown, msg: string) => this.opts.log(`canbus: ${msg}`)
    app.setProviderError = (_id: unknown, msg: string) => this.opts.error(`canbus: ${msg}`)
    this.emitter.on('nmea2000OutAvailable', () => {
      this.claimed = true
      this.opts.log(`address claimed: ${this.address()}`)
    })
    const { addressClaim, productInfo, configurationInfo } = identity(this.opts)
    this.canbus = new Canbus({
      canDevice: this.opts.canInterface,
      app,
      providerId: 'pypilot-to-axiom',
      addressClaim,
      productInfo,
      configurationInfo,
      preferredAddress: this.opts.preferredAddress,
      uniqueNumber: this.opts.uniqueNumber,
      // canboatjs answers every group function with "not supported"
      // unless told not to; the bridge answers them itself.
      disableNAKs: true,
      transmitPGNs: [126208, 126720, 65288, 65345, 65359, 65360, 65379, 127237, 127245, 127250, 127257]
    })
    this.canbus.on('data', (raw: any) => this.frame(raw))
  }

  private frame(raw: any): void {
    const frame: RawFrame = {
      pgn: raw.pgn.pgn,
      src: raw.pgn.src,
      dst: raw.pgn.dst,
      prio: raw.pgn.prio,
      data: Uint8Array.from(raw.data)
    }
    // ISO requests and address claims go to canboatjs' device, which
    // answers them (claim, product info) and defends our address.
    if (frame.pgn === 59904 || frame.pgn === 60928) {
      try {
        const parsed = this.parser.parse({ pgn: raw.pgn, length: raw.length, data: raw.data })
        if (parsed) this.emitter.emit('N2KAnalyzerOut', parsed)
      } catch (e) {
        this.opts.error(`parse ${frame.pgn}: ${String(e)}`)
      }
      return
    }
    const msg = this.assembler.push(frame)
    if (msg) this.onMessage(msg)
  }

  // A new name for the pilot (the default pilot changed): kept for the
  // next request, and sent at once when the address is ours.
  setModelId(name: string): void {
    if (name === this.opts.modelId) return
    this.opts = { ...this.opts, modelId: name }
    const device = this.canbus?.candevice
    if (!device) return
    const { productInfo, configurationInfo } = identity(this.opts)
    if (device.productInfo?.fields) device.productInfo.fields.modelId = productInfo.fields.modelId
    if (device.configurationInfo?.fields) {
      device.configurationInfo.fields.installationDescription1 = configurationInfo.fields.installationDescription1
    }
    if (!this.claimed) return
    try {
      device.sendPGN(device.productInfo)
      device.sendPGN(device.configurationInfo)
    } catch (e) {
      this.opts.error(`product info: ${String(e)}`)
    }
  }

  modelId(): string {
    return this.opts.modelId
  }

  address(): number | undefined {
    if (!this.claimed) return undefined
    return this.canbus?.candevice?.address
  }

  send(msg: OutMessage): void {
    // canboatjs sends anything up to 8 bytes as one plain frame (126720
    // excepted); a short fast-packet message, such as a 126208 Acknowledge,
    // must still go as a fast packet.
    const address = this.address()
    const channel = this.canbus?.channel
    if (isFastPacket(msg.pgn) && msg.pgn !== 126720 && msg.data.length <= 8 && address !== undefined && channel) {
      const id = canId(msg.pgn, msg.prio, msg.dst, address)
      for (const data of fastPacketFrames(msg.data, this.fastSeq)) channel.send({ id, ext: true, data: Buffer.from(data) })
      this.fastSeq = (this.fastSeq + 1) & 7
      return
    }
    this.canbus?.sendPGN(toActisense(msg))
  }

  stop(): void {
    try {
      this.canbus?.candevice?.stop?.()
      this.canbus?.channel?.stop?.()
      this.canbus?.end?.()
    } catch (e) {
      this.opts.error(`stop: ${String(e)}`)
    }
    this.canbus = undefined
    this.claimed = false
  }
}

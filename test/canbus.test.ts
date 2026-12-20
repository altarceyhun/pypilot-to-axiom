import { describe, expect, it } from 'vitest'
import { CanBus } from '../src/n2k/canbus.js'
import { canId, fastPacketFrames } from '../src/n2k/n2k.js'
import { acknowledgeMessage, lockedHeadingMessage } from '../src/n2k/raymarine.js'

const hex = (d: ArrayLike<number>): string => Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase()

function bus() {
  const raw: { id: number; data: string }[] = []
  const plain: string[] = []
  const b = Object.create(CanBus.prototype)
  Object.assign(b, {
    claimed: true,
    fastSeq: 3,
    canbus: {
      candevice: { address: 204 },
      channel: { send: (f: { id: number; data: Buffer }) => raw.push({ id: f.id, data: hex(f.data) }) },
      sendPGN: (s: string) => plain.push(s)
    }
  })
  return { b: b as CanBus, raw, plain }
}

// 19 Dec 2026: sent as one plain frame the Axiom did not take our answers,
// and held the next key back for three seconds.
describe('group function acknowledgements go as fast packets', () => {
  it('frame for frame as the EV-1 answered the Axiom', () => {
    // EV-1, 5 Dec 2026: 0DED06CC#60080263FF000004, 0DED06CC#610000FFFFFFFFFF
    const { b, raw, plain } = bus()
    b.send(acknowledgeMessage(6, 65379, 4))
    expect(raw).toEqual([
      { id: 0x0ded06cc, data: '60080263FF000004' },
      { id: 0x0ded06cc, data: '610000FFFFFFFFFF' }
    ])
    expect(plain).toEqual([])
    b.send(acknowledgeMessage(6, 65379, 4))
    expect(raw[2].data.slice(0, 2)).toBe('80') // next sequence counter
  })

  it('single-frame messages still go through canboatjs', () => {
    const { b, raw, plain } = bus()
    b.send(lockedHeadingMessage(1))
    expect(raw).toEqual([])
    expect(plain).toHaveLength(1)
  })

  it('identifier and frames', () => {
    expect(canId(126208, 3, 0, 204)).toBe(0x0ded00cc)
    expect(fastPacketFrames([2, 0, 0xef, 1, 1, 0], 0)).toEqual([[0, 6, 2, 0, 0xef, 1, 1, 0]])
  })
})

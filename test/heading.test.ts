import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { headingMessage, readHeading } from '../src/heading/index.js'

const require = createRequire(import.meta.url)
const { FromPgn } = require('@canboat/canboatjs')
const parse = (data: number[]) => new FromPgn({}).parsePgnData({ pgn: 127250, src: 204, dst: 255, prio: 2 }, data.length, Buffer.from(data), false)

describe('PGN 127250 Vessel Heading', () => {
  it('is the frame the EV-1 sent (2026-12-05 recording)', () => {
    // 204>255 127250 ff d8 64 ff 7f ff 7f fd
    expect(headingMessage(2.5816)).toMatchObject({ pgn: 127250, dst: 255 })
    expect(headingMessage(2.5816).data).toEqual([0xff, 0xd8, 0x64, 0xff, 0x7f, 0xff, 0x7f, 0xfd])
  })

  it('canboat reads it back as a magnetic heading', () => {
    const f = parse(headingMessage(1.2345).data).fields
    expect(f.heading).toBeCloseTo(1.2345, 4)
    expect(f.reference).toBe('Magnetic')
    expect(f.deviation).toBeUndefined()
    expect(f.variation).toBeUndefined()
  })

  it('wraps a heading into 0 … 2π', () => {
    expect(parse(headingMessage(-0.1).data).fields.heading).toBeCloseTo(2 * Math.PI - 0.1, 3)
  })

  it('takes only finite numbers', () => {
    expect(readHeading(1)).toBe(1)
    expect(readHeading(null)).toBeUndefined()
    expect(readHeading(NaN)).toBeUndefined()
    expect(readHeading('1')).toBeUndefined()
  })
})

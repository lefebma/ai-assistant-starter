/**
 * A small zip writer (card #287). Deflate per entry, UTF-8 names, CRC-32 from
 * node:zlib, no zip64 (an export is capped far below 4 GB). Built in memory:
 * the export refuses to grow past its cap before it gets here.
 */
import { crc32, deflateRawSync } from 'node:zlib'

export interface ZipFile {
  /** Forward slashes, relative, no `..`. */
  name: string
  data: Buffer | string
}

const MAX_ENTRIES = 65_000
const MAX_BYTES = 0xffff_0000

function dosTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, d.getUTCFullYear())
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  }
}

function checkName(name: string): void {
  if (!name || name.startsWith('/') || name.includes('\\') || name.includes('\0') || name.split('/').some((p) => p === '..' || p === '')) {
    throw new Error('bad zip entry name')
  }
}

export function buildZipBuffer(files: ZipFile[], when: Date = new Date()): Buffer {
  if (files.length > MAX_ENTRIES) throw new Error('too many zip entries')
  const { time, date } = dosTime(when)
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const f of files) {
    checkName(f.name)
    const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8')
    const method = raw.length > 0 ? 8 : 0
    const body = method === 8 ? deflateRawSync(raw) : raw
    const name = Buffer.from(f.name, 'utf8')
    const crc = crc32(raw) >>> 0

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x800, 6) // UTF-8 names
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(name.length, 26)
    parts.push(local, name, body)

    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0)
    c.writeUInt16LE(20, 4)
    c.writeUInt16LE(20, 6)
    c.writeUInt16LE(0x800, 8)
    c.writeUInt16LE(method, 10)
    c.writeUInt16LE(time, 12)
    c.writeUInt16LE(date, 14)
    c.writeUInt32LE(crc, 16)
    c.writeUInt32LE(body.length, 20)
    c.writeUInt32LE(raw.length, 24)
    c.writeUInt16LE(name.length, 28)
    c.writeUInt32LE(offset, 42)
    central.push(c, name)

    offset += local.length + name.length + body.length
    if (offset > MAX_BYTES) throw new Error('zip too large')
  }
  const centralSize = central.reduce((n, b) => n + b.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, ...central, end])
}

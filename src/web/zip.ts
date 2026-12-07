/**
 * A small zip writer (card #287). Deflate per entry (asynchronously, so a big
 * export never blocks the event loop), UTF-8 names, a table-driven CRC-32 (the
 * node:zlib one needs Node 22.2), no zip64. Built in memory: every entry is
 * counted against the cap as it is added, so an oversize export stops early.
 */
import { promisify } from 'node:util'
import { deflateRaw } from 'node:zlib'

const deflateRawAsync = promisify(deflateRaw)

/** The export would pass its size or entry limit. The route answers 413. */
export class ExportTooLarge extends Error {
  constructor() {
    super('export_too_large')
  }
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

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

export class ZipBuilder {
  private readonly parts: Buffer[] = []
  private readonly central: Buffer[] = []
  private offset = 0
  private count = 0
  private rawBytes = 0
  private readonly time: number
  private readonly date: number

  /** maxRawBytes: refuse once the uncompressed content added passes this. */
  constructor(
    when: Date = new Date(),
    private readonly maxRawBytes: number = Infinity,
  ) {
    const d = dosTime(when)
    this.time = d.time
    this.date = d.date
  }

  async add(f: ZipFile): Promise<void> {
    checkName(f.name)
    if (this.count + 1 > MAX_ENTRIES) throw new ExportTooLarge()
    const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8')
    this.rawBytes += raw.length
    if (this.rawBytes > this.maxRawBytes) throw new ExportTooLarge()
    const method = raw.length > 0 ? 8 : 0
    const body = method === 8 ? await deflateRawAsync(raw) : raw
    const name = Buffer.from(f.name, 'utf8')
    const crc = crc32(raw)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x800, 6) // UTF-8 names
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(this.time, 10)
    local.writeUInt16LE(this.date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(name.length, 26)
    this.parts.push(local, name, body)

    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0)
    c.writeUInt16LE(20, 4)
    c.writeUInt16LE(20, 6)
    c.writeUInt16LE(0x800, 8)
    c.writeUInt16LE(method, 10)
    c.writeUInt16LE(this.time, 12)
    c.writeUInt16LE(this.date, 14)
    c.writeUInt32LE(crc, 16)
    c.writeUInt32LE(body.length, 20)
    c.writeUInt32LE(raw.length, 24)
    c.writeUInt16LE(name.length, 28)
    c.writeUInt32LE(this.offset, 42)
    this.central.push(c, name)

    this.offset += local.length + name.length + body.length
    this.count++
    if (this.offset > MAX_BYTES) throw new ExportTooLarge()
  }

  finish(): Buffer {
    const centralSize = this.central.reduce((n, b) => n + b.length, 0)
    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50, 0)
    end.writeUInt16LE(this.count, 8)
    end.writeUInt16LE(this.count, 10)
    end.writeUInt32LE(centralSize, 12)
    end.writeUInt32LE(this.offset, 16)
    return Buffer.concat([...this.parts, ...this.central, end])
  }
}

export async function buildZipBuffer(files: ZipFile[], when: Date = new Date(), maxRawBytes: number = Infinity): Promise<Buffer> {
  const z = new ZipBuilder(when, maxRawBytes)
  for (const f of files) await z.add(f)
  return z.finish()
}

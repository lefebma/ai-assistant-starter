/**
 * Card #287: Settings > Export. One zip of the owner's web conversations,
 * memories, goals and pinned decisions. Read only, main chat only, no secrets,
 * no model.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { startOnFreePort } from './helpers/free-port.js'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import { join } from 'node:path'

const h = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  const store = mkdtempSync(join(tmpdir(), 'web-export-store-'))
  const root = mkdtempSync(join(tmpdir(), 'web-export-root-'))
  process.env['AGENT_STORE_DIR'] = store
  process.env['EXPORT_TEST_TOKEN'] = 'sk-test-0123456789abcdefSECRETVALUE'
  return { store, root }
})

vi.mock('../src/config.js', async (orig) => ({
  ...(await orig<typeof import('../src/config.js')>()),
  PRIMARY_CHAT_ID: '4242',
  PROJECT_ROOT: h.root,
}))

/** Bit-by-bit CRC-32, independent of the writer's table and of node:zlib (Node 20 has no crc32). */
function slowCrc32(data: Buffer): number {
  let c = 0xffffffff
  for (const b of data) {
    c ^= b
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  return (c ^ 0xffffffff) >>> 0
}

interface ZipEntry {
  name: string
  data: Buffer
  flags: number
}

/** Reads a zip by its central directory and checks every CRC and size. */
function readZip(buf: Buffer): ZipEntry[] {
  let eocd = -1
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  expect(eocd).toBeGreaterThanOrEqual(0)
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const out: ZipEntry[] = []
  for (let n = 0; n < count; n++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50)
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const crc = buf.readUInt32LE(p + 16)
    const csize = buf.readUInt32LE(p + 20)
    const size = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8')
    expect(buf.readUInt32LE(local)).toBe(0x04034b50)
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const body = buf.subarray(start, start + csize)
    const data = method === 8 ? inflateRawSync(body) : Buffer.from(body)
    expect(data.length, name + ' size').toBe(size)
    expect(slowCrc32(data), name + ' crc').toBe(crc)
    out.push({ name, data, flags })
    p += 46 + nameLen + extraLen + commentLen
  }
  return out
}

const text = (z: ZipEntry[], name: string): string => {
  const e = z.find((x) => x.name === name)
  if (!e) throw new Error('missing ' + name + ' in ' + z.map((x) => x.name).join(','))
  return e.data.toString('utf8')
}

describe('zip writer', () => {
  it('writes a zip the reader and the system tools accept, names with UTF-8 included', async () => {
    const { buildZipBuffer } = await import('../src/web/zip.js')
    const big = 'abc'.repeat(50_000)
    const zip = await buildZipBuffer([
      { name: 'a.txt', data: 'hello' },
      { name: 'dir/é ü.md', data: big },
      { name: 'empty.txt', data: '' },
    ])
    const z = readZip(zip)
    expect(z.map((e) => e.name)).toEqual(['a.txt', 'dir/é ü.md', 'empty.txt'])
    expect(text(z, 'dir/é ü.md')).toBe(big)
    expect(z.every((e) => (e.flags & 0x800) !== 0)).toBe(true)
    expect(zip.length).toBeLessThan(big.length) // deflated
    try {
      const f = join(h.root, 'check.zip')
      writeFileSync(f, zip)
      execFileSync('unzip', ['-tq', f], { stdio: 'pipe' })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err // no unzip on this machine: the reader above is the check
    }
  })

  it('refuses a name that could escape the folder', async () => {
    const { buildZipBuffer } = await import('../src/web/zip.js')
    await expect(buildZipBuffer([{ name: '../x', data: '' }])).rejects.toThrow()
    await expect(buildZipBuffer([{ name: '/x', data: '' }])).rejects.toThrow()
    await expect(buildZipBuffer([{ name: 'a\\b', data: '' }])).rejects.toThrow()
  })

  it('aborts with ExportTooLarge as soon as an entry passes the cap, before the rest is built', async () => {
    const { ZipBuilder, ExportTooLarge } = await import('../src/web/zip.js')
    const z = new ZipBuilder(new Date(), 1000)
    await z.add({ name: 'ok.txt', data: 'x'.repeat(600) })
    await expect(z.add({ name: 'big.txt', data: 'y'.repeat(600) })).rejects.toBeInstanceOf(ExportTooLarge)
  })

  it('throws ExportTooLarge, not a generic error, past the entry limit', async () => {
    const { ZipBuilder, ExportTooLarge } = await import('../src/web/zip.js')
    const z = new ZipBuilder()
    ;(z as unknown as { count: number }).count = 65_000
    await expect(z.add({ name: 'one-more.txt', data: '' })).rejects.toBeInstanceOf(ExportTooLarge)
  })

  it('matches the known CRC-32 check value', async () => {
    const { crc32 } = await import('../src/web/zip.js')
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926)
  })
})

describe('GET /api/web/export', () => {
  let port = 0
  let server: typeof import('../src/http-server.js')
  const cookies: Record<string, string> = {}

  beforeAll(async () => {
    const db = await import('../src/db.js')
    db.initDatabase()
    db.addAuthorizedChat('777', 'second person', '4242')
    db.setAuthorizedChatLevel('777', 'full')
    const conv = await import('../src/web/conversations.js')
    const c1 = conv.createConversation('4242', '', Date.parse('2026-12-01T15:00:00Z'))
    conv.updateConversation('4242', c1.id, { title: 'Invoice chat / Q4: "plan"' })
    conv.addMessage(c1.id, 'user', 'What is the **late fee** policy?', [{ path: '/secret/place/a.pdf', name: 'a.pdf', kind: 'document' }], [], Date.parse('2026-12-01T15:01:00Z'))
    conv.addMessage(c1.id, 'assistant', 'Five percent after 30 days.\n\n```\ncode\n```', [], ['Send', 'Edit'], Date.parse('2026-12-01T15:02:00Z'))
    conv.addMessage(c1.id, 'user', 'said aloud', [], [], Date.parse('2026-12-01T15:03:00Z'), 'voice')
    const c2 = conv.createConversation('4242', '', Date.parse('2026-12-02T15:00:00Z'))
    conv.addMessage(c2.id, 'user', 'second chat', [], [], Date.parse('2026-12-02T15:01:00Z'))
    const other = conv.createConversation('777', '', Date.parse('2026-12-02T16:00:00Z'))
    conv.addMessage(other.id, 'user', 'OTHERCHAT private words', [], [], Date.parse('2026-12-02T16:01:00Z'))

    const d = db.getDb()
    const ins = d.prepare('INSERT INTO memories (chat_id, topic_key, content, sector, salience, created_at, accessed_at, origin) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    ins.run('4242', null, 'Marc prefers Fridays', 'semantic', 2.5, 1_764_000_000, 1_764_000_000, 'owner')
    ins.run('4242', null, 'Old address was 1 Main St', 'semantic', 1, 1_763_000_000, 1_763_000_000, 'owner')
    ins.run('4242::project::p1', null, 'Project scoped fact', 'episodic', 1, 1_764_000_100, 1_764_000_100, 'assistant')
    ins.run('777', null, 'OTHERCHAT memory', 'semantic', 1, 1_764_000_000, 1_764_000_000, 'owner')
    d.prepare('UPDATE memories SET retired_at = ?, retired_reason = ? WHERE content LIKE ?').run(1_764_100_000, 'superseded', 'Old address%')
    const id = (d.prepare('SELECT id FROM memories WHERE content = ?').get('Marc prefers Fridays') as { id: number }).id
    d.prepare('INSERT INTO memory_topics (memory_id, chat_id, topic) VALUES (?, ?, ?)').run(id, '4242', 'schedule')

    const dec = await import('../src/memory/decisions.js')
    dec.pinDecision('4242', 'Send invoices to billing@', 'invoices')
    dec.pinDecision('777', 'OTHERCHAT decision')

    // Things that must never travel: a session row, a secret-shaped value in the store.
    d.prepare('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, ?)').run('some_token', 'tok-SHOULD-NOT-LEAK-123', 1)

    mkdirSync(h.root, { recursive: true })
    writeFileSync(join(h.root, 'PROFILE.md'), '# About\n\n## Priorities\n\n- [ ] Ship the site\n- [x] Hire a bookkeeper\n\n## Other\n\n- not a goal\n')

    const sessions = await import('../src/web/sessions.js')
    server = await import('../src/http-server.js')
    port = await startOnFreePort(server)
    for (const chat of ['4242', '777']) {
      const { token } = sessions.mintWebLink(chat)
      cookies[chat] = `havn_web=${sessions.exchangeWebLink(token, 'test')!.sessionId}`
    }
  })
  afterAll(async () => {
    await server.stopHttpServer()
  })

  const get = (cookie?: string) =>
    fetch(`http://127.0.0.1:${port}/api/web/export`, { headers: cookie ? { Cookie: cookie } : {} })

  async function exportZip(): Promise<{ res: Response; zip: Buffer; z: ZipEntry[] }> {
    const res = await get(cookies['4242'])
    expect(res.status).toBe(200)
    const zip = Buffer.from(await res.arrayBuffer())
    return { res, zip, z: readZip(zip) }
  }

  it('refuses a request without a session', async () => {
    expect((await get()).status).toBe(401)
  })

  it('answers any other chat with not_found', async () => {
    const r = await get(cookies['777'])
    expect(r.status).toBe(404)
    expect(((await r.json()) as { error: string }).error).toBe('not_found')
  })

  it('does not accept writes', async () => {
    const r = await fetch(`http://127.0.0.1:${port}/api/web/export`, {
      method: 'POST',
      headers: { Cookie: cookies['4242']!, 'X-Havn-Web': '1', 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(r.status).toBeGreaterThanOrEqual(400)
  })

  it('sends a dated zip as an attachment, never cached, and the zip is valid', async () => {
    const { res, zip } = await exportZip()
    expect(res.headers.get('content-type')).toBe('application/zip')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="havn-export-\d{4}-\d{2}-\d{2}\.zip"$/)
    expect(Number(res.headers.get('content-length'))).toBe(zip.length)
    expect(zip.subarray(0, 4).toString('hex')).toBe('504b0304')
  })

  it('has the documented layout and a manifest whose counts match', async () => {
    const { z } = await exportZip()
    const names = z.map((e) => e.name)
    expect(names).toEqual(expect.arrayContaining(['README.md', 'manifest.json', 'conversations.json', 'memories.json', 'goals.json', 'decisions.json']))
    const manifest = JSON.parse(text(z, 'manifest.json'))
    expect(manifest.format).toBe('havn-export')
    expect(manifest.format_version).toBe(1)
    expect(Date.parse(manifest.exported_at)).not.toBeNaN()
    expect(manifest.counts).toEqual({ conversations: 2, messages: 4, memories: 3, goals: 2, decisions: 1 })
    expect(manifest.privacy_filter).toBeDefined()
    expect(manifest.excluded.join(' ')).toMatch(/secret/i)
    expect(names.filter((n) => /^conversations\/.+\.md$/.test(n))).toHaveLength(2)
    expect(text(z, 'README.md')).toContain('format_version')
  })

  it('exports conversations as JSON with roles, times and the voice tag', async () => {
    const { z } = await exportZip()
    const body = JSON.parse(text(z, 'conversations.json'))
    expect(body.format_version).toBe(1)
    const c = body.conversations.find((x: any) => x.title.startsWith('Invoice chat'))
    expect(c.created_at).toBe('2026-12-01T15:00:00.000Z')
    expect(c.messages.map((m: any) => [m.role, m.source])).toEqual([
      ['user', ''],
      ['assistant', ''],
      ['user', 'voice'],
    ])
    expect(c.messages[0].created_at).toBe('2026-12-01T15:01:00.000Z')
    expect(c.messages[0].content).toContain('**late fee**')
    // Attachment names travel, their local paths and bytes do not.
    expect(c.messages[0].attachments).toEqual([{ name: 'a.pdf', kind: 'document' }])
    expect(JSON.stringify(body)).not.toContain('/secret/place')
  })

  it('writes a readable markdown file per conversation, safe filenames', async () => {
    const { z } = await exportZip()
    const md = z.find((e) => /^conversations\/2026-12-01-.*\.md$/.test(e.name))!
    expect(md.name).toMatch(/^conversations\/[A-Za-z0-9._-]+\.md$/)
    const t = md.data.toString('utf8')
    expect(t).toMatch(/^# Invoice chat/)
    expect(t).toContain('What is the **late fee** policy?')
    expect(t).toMatch(/\*\*You\*\*/)
    expect(t).toMatch(/\*\*Assistant\*\*/)
    expect(t).toMatch(/Voice call/)
    expect(t).toContain('Five percent after 30 days.')
  })

  it('includes the owner memories with flags, project-scoped ones too, retired ones marked', async () => {
    const { z } = await exportZip()
    const mem = JSON.parse(text(z, 'memories.json'))
    expect(mem.memories).toHaveLength(3)
    const fridays = mem.memories.find((m: any) => m.content === 'Marc prefers Fridays')
    expect(fridays).toMatchObject({ type: 'semantic', salience: 2.5, origin: 'owner', topics: ['schedule'], retired: false })
    expect(fridays.created_at).toBe(new Date(1_764_000_000 * 1000).toISOString())
    const old = mem.memories.find((m: any) => m.content.startsWith('Old address'))
    expect(old.retired).toBe(true)
    expect(old.retired_reason).toBe('superseded')
    expect(mem.memories.find((m: any) => m.content === 'Project scoped fact')).toBeDefined()
  })

  it('includes goals and pinned decisions', async () => {
    const { z } = await exportZip()
    const goals = JSON.parse(text(z, 'goals.json'))
    expect(goals.goals.map((g: any) => [g.text, g.done])).toEqual([['Ship the site', false], ['Hire a bookkeeper', true]])
    const dec = JSON.parse(text(z, 'decisions.json'))
    expect(dec.decisions.map((d: any) => [d.topic, d.text])).toEqual([['invoices', 'Send invoices to billing@']])
  })

  it("leaves other chats' data out", async () => {
    const { z } = await exportZip()
    const all = z.map((e) => e.name + '\n' + e.data.toString('utf8')).join('\n')
    expect(all).not.toContain('OTHERCHAT')
  })

  it('carries no secret-shaped values or store tokens', async () => {
    const { z, zip } = await exportZip()
    const all = z.map((e) => e.name + '\n' + e.data.toString('utf8')).join('\n')
    expect(all).not.toContain(process.env['EXPORT_TEST_TOKEN']!)
    expect(all).not.toContain('tok-SHOULD-NOT-LEAK')
    expect(all).not.toContain('havn_web=')
    expect(zip.toString('latin1')).not.toContain('tok-SHOULD-NOT-LEAK')
    expect(z.map((e) => e.name).join(' ')).not.toMatch(/env|vault|token|session|audit|usage/i)
    const sessions = await import('../src/web/sessions.js')
    const { token } = sessions.mintWebLink('4242')
    expect(all).not.toContain(token)
  })

  it('notes the privacy filter in the manifest and still exports unmasked', async () => {
    const priv = await import('../src/privacy/index.js')
    const spy = vi.spyOn(priv, 'privacyOnFor').mockReturnValue(true)
    try {
      const { z } = await exportZip()
      const m = JSON.parse(text(z, 'manifest.json'))
      expect(m.privacy_filter.on).toBe(true)
      expect(m.privacy_filter.note).toMatch(/not masked|unmasked/i)
      expect(text(z, 'conversations.json')).toContain('late fee')
    } finally {
      spy.mockRestore()
    }
  })

  it('does not run twice at once (429 export_busy) and recovers', async () => {
    const mod = await import('../src/web/export-routes.js')
    const release = mod.tryAcquireExport()
    expect(release).not.toBeNull()
    const r = await get(cookies['4242'])
    expect(r.status).toBe(429)
    expect(((await r.json()) as { error: string }).error).toBe('export_busy')
    release!()
    expect((await get(cookies['4242'])).status).toBe(200)
  })

  it('refuses over the size cap with 413 and frees the slot', async () => {
    const mod = await import('../src/web/export-routes.js')
    const old = mod.exportLimits.maxBytes
    mod.exportLimits.maxBytes = 200
    try {
      const r = await get(cookies['4242'])
      expect(r.status).toBe(413)
      expect(((await r.json()) as { error: string }).error).toBe('export_too_large')
    } finally {
      mod.exportLimits.maxBytes = old
    }
    expect((await get(cookies['4242'])).status).toBe(200)
  })

  it('logs counts only', async () => {
    const { logger } = await import('../src/logger.js')
    const calls: unknown[] = []
    const spy = vi.spyOn(logger, 'info').mockImplementation(((...a: unknown[]) => void calls.push(a)) as never)
    try {
      await get(cookies['4242'])
    } finally {
      spy.mockRestore()
    }
    const logged = JSON.stringify(calls)
    expect(logged).toContain('conversations')
    expect(logged).not.toContain('late fee')
    expect(logged).not.toContain('Invoice chat')
    expect(logged).not.toContain('Fridays')
  })
})

describe('export edge cases', () => {
  it('gives two chats with the same title and id prefix distinct entry names', async () => {
    const db = await import('../src/db.js')
    db.initDatabase()
    const conv = await import('../src/web/conversations.js')
    const a = conv.createConversation('5150', '', Date.parse('2026-12-03T10:00:00Z'))
    const b = conv.createConversation('5150', '', Date.parse('2026-12-03T11:00:00Z'))
    for (const c of [a, b]) conv.updateConversation('5150', c.id, { title: 'Same title' })
    const real = db.getDb()
    // Force the same 8-character id prefix on both rows.
    const sameId = (x: string, y: string) => real.prepare('UPDATE web_conversations SET id = ? WHERE id = ?').run(x, y)
    sameId('abcdefgh-1', a.id)
    sameId('abcdefgh-2', b.id)
    const { buildExport } = await import('../src/web/export.js')
    const { zip } = await buildExport('5150', { maxBytes: 10_000_000 })
    const names = readZip(zip).map((e) => e.name).filter((n) => n.startsWith('conversations/'))
    expect(names).toHaveLength(2)
    expect(new Set(names).size).toBe(2)
  })

  it('exports an empty account as a valid zip', async () => {
    const { buildExport } = await import('../src/web/export.js')
    const { zip, counts } = await buildExport('6000', { maxBytes: 10_000_000 })
    expect(counts.conversations).toBe(0)
    expect(counts.memories).toBe(0)
    const z = readZip(zip)
    expect(JSON.parse(text(z, 'conversations.json')).conversations).toEqual([])
    expect(JSON.parse(text(z, 'memories.json')).memories).toEqual([])
    expect(z.map((e) => e.name)).toEqual(expect.arrayContaining(['manifest.json', 'README.md', 'goals.json', 'decisions.json']))
  })

  it('does not leak a chat whose id is a string prefix of the primary id', async () => {
    const db = await import('../src/db.js')
    db.initDatabase()
    const d = db.getDb()
    const ins = d.prepare('INSERT INTO memories (chat_id, topic_key, content, sector, salience, created_at, accessed_at, origin) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    ins.run('42', null, 'PREFIXCHAT memory', 'semantic', 1, 1_764_000_000, 1_764_000_000, 'owner')
    ins.run('42::project::p9', null, 'PREFIXCHAT project memory', 'semantic', 1, 1_764_000_000, 1_764_000_000, 'owner')
    ins.run('424299', null, 'LONGERCHAT memory', 'semantic', 1, 1_764_000_000, 1_764_000_000, 'owner')
    const { buildExport } = await import('../src/web/export.js')
    const { zip } = await buildExport('4242', { maxBytes: 10_000_000 })
    const all = readZip(zip).map((e) => e.data.toString('utf8')).join('\n')
    expect(all).not.toContain('PREFIXCHAT')
    expect(all).not.toContain('LONGERCHAT')
    const { zip: zip2 } = await buildExport('42', { maxBytes: 10_000_000 })
    const mem = JSON.parse(text(readZip(zip2), 'memories.json')).memories.map((m: any) => m.content)
    expect(mem).toEqual(expect.arrayContaining(['PREFIXCHAT memory', 'PREFIXCHAT project memory']))
    expect(mem).not.toContain('LONGERCHAT memory')
  })
})

describe('the page wording', () => {
  it('names the file and the errors', async () => {
    const e = await import('../public/app/export.js')
    expect(e.exportFilename('attachment; filename="havn-export-2026-12-07.zip"')).toBe('havn-export-2026-12-07.zip')
    expect(e.exportFilename('attachment; filename="../../evil.sh"', new Date('2026-12-08T00:00:00Z'))).toBe('havn-export-2026-12-08.zip')
    expect(e.exportFilename('')).toMatch(/^havn-export-\d{4}-\d{2}-\d{2}\.zip$/)
    expect(e.exportErrorText(429)).toMatch(/already running/)
    expect(e.exportErrorText(413)).toMatch(/too large/)
    expect(e.exportErrorText(500)).toMatch(/Could not/)
    expect(e.EXPORT_NOTE).toMatch(/not included/)
    expect(e.EXPORT_NOTE).not.toContain('—')
  })
})

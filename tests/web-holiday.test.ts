/**
 * Holiday mode API (ADO #227): same state as /holiday. Primary chat only.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { startOnFreePort } from './helpers/free-port.js'

vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  process.env['AGENT_STORE_DIR'] = mkdtempSync(join(tmpdir(), 'web-holiday-store-'))
})

vi.mock('../src/config.js', async (orig) => ({
  ...(await orig<typeof import('../src/config.js')>()),
  PRIMARY_CHAT_ID: '4242',
}))

let port = 0
let server: typeof import('../src/http-server.js')
let db: typeof import('../src/db.js')
let st: typeof import('../src/holiday/state.js')
const cookies: Record<string, string> = {}

beforeAll(async () => {
  db = await import('../src/db.js')
  db.initDatabase()
  db.addAuthorizedChat('777', 'second person', '4242')
  db.setAuthorizedChatLevel('777', 'full')
  db.createTask('t-bills', '4242', 'Remind me about bills', '0 9 1 * *', Math.floor(Date.now() / 1000) + 3600, 'Bill reminder', 'announce', 'America/Toronto')
  st = await import('../src/holiday/state.js')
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

beforeEach(() => {
  db.getDb().exec("DELETE FROM app_state WHERE key = 'holiday.state'")
})

const url = () => `http://127.0.0.1:${port}/api/web/holiday`
const get = (chat: string | null) => fetch(url(), { headers: chat ? { Cookie: cookies[chat]! } : {} })
const post = (body: unknown, chat = '4242') =>
  fetch(url(), { method: 'POST', headers: { Cookie: cookies[chat]!, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

describe('/api/web/holiday', () => {
  it('needs a session and is primary chat only', async () => {
    expect((await get(null)).status).toBe(401)
    expect((await get('777')).status).toBe(403)
    expect((await post({ on: true }, '777')).status).toBe(403)
    expect(st.getHoliday().on).toBe(false)
  })

  it('shows the kinds and the recurring tasks to keep', async () => {
    const j = await (await get('4242')).json()
    expect(j.on).toBe(false)
    expect(j.kinds.map((k: { id: string }) => k.id)).toEqual(['tasks', 'email', 'vip', 'briefings', 'tips', 'updates'])
    expect(j.tasks).toEqual([{ id: 't-bills', name: 'Bill reminder', kept: false }])
  })

  it('turns on with an end date, keeps choices, and off returns the summary', async () => {
    await post({ keep: { kind: 'vip', kept: true } })
    await post({ keepTask: { id: 't-bills', kept: true } })
    const r = await (await post({ on: true, until: '2099-01-05' })).json()
    expect(r).toMatchObject({ ok: true, on: true, message: null })
    expect(r.until).toBeGreaterThan(Date.now())
    expect(st.holidayMutes('vip')).toBe(false)
    expect(st.taskMuted('t-bills')).toBe(false)
    expect(st.holidayMutes('email')).toBe(true)
    st.noteSkipped('email', 4)
    const off = await (await post({ on: false })).json()
    expect(off.on).toBe(false)
    expect(off.message).toContain('did not check 4 new emails for alerts')
  })

  it('refuses a past end date and bad bodies without changing anything', async () => {
    const past = await post({ on: true, until: '2001-01-01' })
    expect(past.status).toBe(400)
    expect((await past.json()).error).toBe('bad_until')
    expect((await post({ keep: { kind: 'everything', kept: true } })).status).toBe(400)
    expect((await post({ keep: ['vip'] })).status).toBe(400)
    const feb = await post({ until: '2099-02-31' })
    expect(feb.status).toBe(400)
    expect((await feb.json()).message).toBe('That is not a real date.')
    expect((await post({ on: 'yes' })).status).toBe(400)
    expect((await post({ until: 'Jan 5' })).status).toBe(400)
    expect(st.getHoliday().on).toBe(false)
  })
})

describe('/api/web/holiday date before switch', () => {
  it('a date picked while off is kept, and the switch uses it', async () => {
    const r1 = await (await post({ until: '2099-01-05' })).json()
    expect(r1.on).toBe(false)
    expect(r1.until).toBeGreaterThan(Date.now())
    const r2 = await (await post({ on: true })).json()
    expect(r2).toMatchObject({ on: true, until: r1.until })
  })
})

describe('/api/web/holiday keep, one item at a time', () => {
  it('two keep changes in a row both stick, and unkeep removes only that one', async () => {
    await Promise.all([post({ keep: { kind: 'vip', kept: true } }), post({ keep: { kind: 'tips', kept: true } })])
    expect([...st.getHoliday().keep].sort()).toEqual(['tips', 'vip'])
    await post({ keep: { kind: 'tips', kept: false } })
    expect(st.getHoliday().keep).toEqual(['vip'])
  })
})

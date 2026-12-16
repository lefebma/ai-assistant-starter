/**
 * General settings API: auto-update, time format, time zone and quiet hours.
 * Primary chat only; any other signed-in chat gets 403.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { startOnFreePort } from './helpers/free-port.js'

vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  process.env['AGENT_STORE_DIR'] = mkdtempSync(join(tmpdir(), 'web-general-store-'))
})

vi.mock('../src/config.js', async (orig) => ({
  ...(await orig<typeof import('../src/config.js')>()),
  PRIMARY_CHAT_ID: '4242',
}))

let port = 0
let server: typeof import('../src/http-server.js')
let env: typeof import('../src/env.js')
let db: typeof import('../src/db.js')
const cookies: Record<string, string> = {}
const WARNING = 'Needs quiet hours of at least 2 hours to install.'

beforeAll(async () => {
  db = await import('../src/db.js')
  db.initDatabase()
  db.addAuthorizedChat('777', 'second person', '4242')
  db.setAuthorizedChatLevel('777', 'full')
  env = await import('../src/env.js')
  const sessions = await import('../src/web/sessions.js')
  server = await import('../src/http-server.js')
  port = await startOnFreePort(server)
  for (const chat of ['4242', '777']) {
    const { token } = sessions.mintWebLink(chat)
    cookies[chat] = `havn_web=${sessions.exchangeWebLink(token, 'test')!.sessionId}`
  }
})

afterAll(async () => {
  env.setTimezoneOverride(null)
  await server.stopHttpServer()
})

afterEach(async () => {
  env.setTimezoneOverride(null)
  for (const k of ['general.autoUpdate', 'general.timeFormat24h', 'timezone']) db.setAppState(k, '')
  await post({ quietHours: null }, '4242')
})

const url = () => `http://127.0.0.1:${port}/api/web/general`
const get = (chat: string | null) => fetch(url(), { headers: chat ? { Cookie: cookies[chat]! } : {} })
const post = (body: unknown, chat = '4242') =>
  fetch(url(), { method: 'POST', headers: { Cookie: cookies[chat]!, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

describe('GET /api/web/general', () => {
  // First on purpose: afterEach resets quiet hours, so only this test sees a pristine store.
  it('returns defaults', async () => {
    const j = await (await get('4242')).json()
    expect(j.autoUpdate).toEqual({ on: false, available: true, warning: null })
    expect(j.timeFormat24h).toBe(false)
    expect(typeof j.timeZone).toBe('string')
    expect(j.quietHours).toEqual({ start: '22:00', end: '07:00' })
  })

  it('needs a session', async () => {
    expect((await get(null)).status).toBe(401)
  })

  it('is primary chat only', async () => {
    expect((await get('777')).status).toBe(403)
    expect((await post({ autoUpdate: true }, '777')).status).toBe(403)
  })
})

describe('POST /api/web/general', () => {
  it('round-trips auto-update and time format', async () => {
    await post({ autoUpdate: true, timeFormat24h: true })
    const j = await (await get('4242')).json()
    expect(j.autoUpdate.on).toBe(true)
    expect(j.timeFormat24h).toBe(true)
    expect(db.getAppState('general.timeFormat24h')).toBe('1')
    await post({ timeFormat24h: false })
    expect(db.getAppState('general.timeFormat24h')).toBe('0')
  })

  it('round-trips quiet hours, with and without the warning', async () => {
    let j = await (await post({ quietHours: { start: '23:00', end: '07:00' } })).json()
    expect(j.quietHours).toEqual({ start: '23:00', end: '07:00' })
    expect(j.autoUpdate.warning).toBeNull()
    j = await (await post({ quietHours: { start: '01:00', end: '02:00' } })).json()
    expect(j.quietHours).toEqual({ start: '01:00', end: '02:00' })
    expect(j.autoUpdate.warning).toBe(WARNING)
    j = await (await post({ quietHours: null })).json()
    expect(j.quietHours).toBeNull()
    expect(j.autoUpdate.warning).toBe(WARNING)
  })

  it('a time zone change is visible to installTimezone at once', async () => {
    const r = await post({ timeZone: 'Europe/Paris' })
    expect(r.status).toBe(200)
    expect((await r.json()).timeZone).toBe('Europe/Paris')
    expect(db.getAppState('timezone')).toBe('Europe/Paris')
    expect(env.installTimezone()).toBe('Europe/Paris')
  })

  it('an invalid time zone is a 400 and changes nothing', async () => {
    const r = await post({ timeZone: 'Mars/Olympus', autoUpdate: true, timeFormat24h: true })
    expect(r.status).toBe(400)
    const j = await (await get('4242')).json()
    expect(j.autoUpdate.on).toBe(false)
    expect(j.timeFormat24h).toBe(false)
    expect(db.getAppState('timezone')).toBeFalsy()
  })

  it('bad quiet hours are a 400 and change nothing else', async () => {
    const r = await post({ autoUpdate: true, quietHours: { start: '07:00', end: '07:00' } })
    expect(r.status).toBe(400)
    expect((await (await get('4242')).json()).autoUpdate.on).toBe(false)
  })

  it('rejects wrong types', async () => {
    expect((await post({ autoUpdate: 'yes' })).status).toBe(400)
    expect((await post([])).status).toBe(400)
  })
})

describe('parseGeneralChange and isValidTimeZone', () => {
  it('type-checks only', async () => {
    const m = await import('../src/web/general-routes.js')
    expect(m.parseGeneralChange({ timeZone: 'Mars/Olympus' })).toEqual({ timeZone: 'Mars/Olympus' })
    expect(m.parseGeneralChange({ timeZone: 5 })).toBeNull()
    expect(m.isValidTimeZone('Europe/Paris')).toBe(true)
    expect(m.isValidTimeZone('Mars/Olympus')).toBe(false)
  })
})

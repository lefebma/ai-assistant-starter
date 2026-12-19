/**
 * AI signature settings API (card #314).
 * Primary chat only; any other signed-in chat gets 403.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { startOnFreePort } from './helpers/free-port.js'

vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  process.env['OWNER_NAME'] = 'Jane'
  process.env['AGENT_STORE_DIR'] = mkdtempSync(join(tmpdir(), 'web-aisig-store-'))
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

beforeAll(async () => {
  db = await import('../src/db.js')
  db.initDatabase()
  db.addAuthorizedChat('777', 'second person', '4242')
  db.setAuthorizedChatLevel('777', 'full')
  env = await import('../src/env.js')
  const conn = await import('../src/web/connections.js')
  conn.setConnectionDepsForTest({
    ...conn.defaultConnectionDeps,
    gmailAccounts: async () => ['jane@gmail.test'],
    outlookAccounts: () => ['Jane@Work.test'],
    imapAccounts: () => [],
  })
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

const url = () => `http://127.0.0.1:${port}/api/web/ai-signature`
const get = (chat: string | null) => fetch(url(), { headers: chat ? { Cookie: cookies[chat]! } : {} })
const post = (body: unknown, chat = '4242') =>
  fetch(url(), { method: 'POST', headers: { Cookie: cookies[chat]!, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

describe('AI signature settings API', () => {
  it('is off by default, carries the owner line, the mailboxes and Slack', async () => {
    const j = await (await get('4242')).json()
    expect(j.enabled).toBe(false)
    expect(j.line).toBe("Sent by Jane's AI assistant.")
    expect(j.accounts.map((a: { id: string }) => a.id)).toEqual(['jane@gmail.test', 'jane@work.test', 'slack'])
    expect(j.accounts.every((a: { override: unknown }) => a.override === null)).toBe(true)
  })
  it('needs a session and is primary only', async () => {
    expect((await get(null)).status).toBe(401)
    expect((await get('777')).status).toBe(403)
    expect((await post({ enabled: true }, '777')).status).toBe(403)
    expect(db.getAppState('aisig.enabled')).toBeFalsy()
  })
  it('persists the switch and a per-account override, and clears it', async () => {
    await post({ enabled: true })
    expect(db.getAppState('aisig.enabled')).toBe('1')
    let j = await (await post({ account: { id: 'slack', value: false } })).json()
    expect(j.accounts.find((a: { id: string }) => a.id === 'slack').override).toBe(false)
    j = await (await post({ account: { id: 'slack', value: null } })).json()
    expect(j.accounts.find((a: { id: string }) => a.id === 'slack').override).toBeNull()
    await post({ enabled: false })
    expect((await (await get('4242')).json()).enabled).toBe(false)
  })
  it('refuses bad input and changes nothing', async () => {
    expect((await post({ enabled: 'yes' })).status).toBe(400)
    expect((await post({ account: { id: 'nobody@nowhere.test', value: true } })).status).toBe(400)
    expect((await post({ account: { id: 'jane@work.test', value: true } })).status).toBe(200)
    expect(JSON.parse(db.getAppState('aisig.accounts')!)).toEqual({ 'jane@work.test': true })
    expect((await post({})).status).toBe(400)
    expect(db.getAppState('aisig.enabled')).toBe('0')
  })
})

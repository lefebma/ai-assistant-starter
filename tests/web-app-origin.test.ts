/**
 * The Havn iOS app's bundled web UI (ADO #217): requests from
 * `capacitor://localhost` get CORS for that origin only and sign in with a
 * bearer web-session token. Browsers keep the cookie, unchanged.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { startOnFreePort } from './helpers/free-port.js'
import { mkdtempSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('../src/config.js', async (orig) => ({
  ...(await orig<typeof import('../src/config.js')>()),
  PRIMARY_CHAT_ID: '4242',
}))

let port = 0
let sessions: typeof import('../src/web/sessions.js')
let db: typeof import('../src/db.js')
let server: typeof import('../src/http-server.js')
let updater: typeof import('../src/updater.js')

const PRIMARY = '4242'
const BEARER = 'test-bearer'
const APP = 'capacitor://localhost'

beforeAll(async () => {
  process.env['AGENT_STORE_DIR'] = mkdtempSync(join(tmpdir(), 'web-app-origin-'))
  process.env['HTTP_BEARER_TOKEN'] = BEARER
  db = await import('../src/db.js')
  db.initDatabase()
  sessions = await import('../src/web/sessions.js')
  await import('../src/web/http.js')
  server = await import('../src/http-server.js')
  updater = await import('../src/updater.js')
  port = await startOnFreePort(server)
})

afterAll(async () => {
  await server.stopHttpServer()
})

type Res = { status: number; body: string; headers: import('node:http').IncomingHttpHeaders }

/** Raw request, so Origin and the other browser headers go out exactly as given. */
function call(method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let b = ''
      res.on('data', (c) => (b += c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: b, headers: res.headers }))
    })
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

function appToken(chatId: string): string {
  const { token } = sessions.mintWebLink(chatId)
  return sessions.exchangeWebLink(token, 'Havn app (iPhone)', Date.now(), 'app')!.sessionId
}

function browserCookie(chatId: string): string {
  const { token } = sessions.mintWebLink(chatId)
  return `havn_web=${sessions.exchangeWebLink(token, 'Safari')!.sessionId}`
}

const fromApp = (token?: string, extra: Record<string, string> = {}) => ({
  Origin: APP,
  'Sec-Fetch-Site': 'cross-site',
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
  ...extra,
})

function expectAppCors(r: Res): void {
  expect(r.headers['access-control-allow-origin']).toBe(APP)
  expect(String(r.headers['vary'] ?? '')).toMatch(/\bOrigin\b/)
  expect(r.headers['access-control-allow-credentials']).toBeUndefined()
}

function expectNoCors(r: Res): void {
  expect(r.headers['access-control-allow-origin']).toBeUndefined()
}

function idHashOf(token: string): string {
  return sessions.resolveWebSession(token)!.idHash
}

describe('preflight', () => {
  it('answers the app origin with exactly the allowed methods and headers', async () => {
    const r = await call('OPTIONS', '/api/web/me', {
      Origin: APP,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization, content-type',
    })
    expect(r.status).toBe(204)
    expectAppCors(r)
    expect(r.headers['access-control-allow-methods']).toBe('GET, POST, PUT, PATCH, DELETE')
    expect(r.headers['access-control-allow-headers']).toBe('Authorization, Content-Type, Accept, X-Havn-Web')
    expect(r.headers['access-control-max-age']).toBe('600')
  })
  it('gives any other origin nothing', async () => {
    const r = await call('OPTIONS', '/api/web/me', { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' })
    expect(r.status).not.toBe(204)
    expectNoCors(r)
  })
  it('gives a same-origin preflight the old 405', async () => {
    const r = await call('OPTIONS', '/api/web/me')
    expect(r.status).toBe(405)
    expectNoCors(r)
  })
})

describe('app requests', () => {
  it('accept a bearer app token from the app origin', async () => {
    const r = await call('GET', '/api/web/me', fromApp(appToken(PRIMARY)))
    expect(r.status).toBe(200)
    expectAppCors(r)
    expect(r.headers['access-control-expose-headers']).toBe('Content-Disposition')
    expect(r.headers['set-cookie']).toBeUndefined()
    expect(JSON.parse(r.body).chatId).toBe(PRIMARY)
  })
  it('accept a browser session id as bearer too: the token is the credential, not its kind', async () => {
    // Kind is a label for the devices list; it grants nothing by itself.
    const id = browserCookie(PRIMARY).slice('havn_web='.length)
    expect((await call('GET', '/api/web/me', fromApp(id))).status).toBe(200)
  })
  it('ignore a valid browser cookie', async () => {
    const r = await call('GET', '/api/web/me', fromApp(undefined, { Cookie: browserCookie(PRIMARY) }))
    expect(r.status).toBe(401)
    expectAppCors(r)
  })
  it('refuse the box bearer token', async () => {
    const r = await call('GET', '/api/web/me', fromApp(BEARER))
    expect(r.status).toBe(401)
    expectAppCors(r)
  })
  it('refuse a malformed Authorization header', async () => {
    const t = appToken(PRIMARY)
    expect((await call('GET', '/api/web/me', { Origin: APP, Authorization: `bearer ${t}` })).status).toBe(200)
    for (const auth of [`Basic ${t}`, `Bearer`, `Bearer  `, t, `Bearer ${t} extra`]) {
      const r = await call('GET', '/api/web/me', { Origin: APP, Authorization: auth })
      expect(r.status, auth).toBe(401)
    }
  })
  it('carry CORS on errors too', async () => {
    const t = appToken(PRIMARY)
    const missing = await call('GET', '/api/web/nope', fromApp(t))
    expect(missing.status).toBe(404)
    expectAppCors(missing)
    const badType = await call('POST', '/api/web/goals', fromApp(t, { 'Content-Type': 'text/plain' }), 'x')
    expect(badType.status).toBe(415)
    expectAppCors(badType)
  })
  it('send no cookie when the session slides', async () => {
    const t = appToken(PRIMARY)
    db.getDb().prepare('UPDATE web_sessions SET last_seen_at = last_seen_at - ? WHERE id_hash = ?').run(2 * 3600_000, idHashOf(t))
    const r = await call('GET', '/api/web/me', fromApp(t))
    expect(r.status).toBe(200)
    expect(r.headers['set-cookie']).toBeUndefined()
  })
})

describe('everyone else', () => {
  it('gets nothing for an app token without the app origin', async () => {
    const t = appToken(PRIMARY)
    const r = await call('GET', '/api/web/me', { Authorization: `Bearer ${t}` })
    expect(r.status).toBe(401)
    expectNoCors(r)
  })
  it('gets 403 and no CORS from a foreign origin, bearer or not', async () => {
    const t = appToken(PRIMARY)
    const r = await call('GET', '/api/web/me', { Origin: 'https://evil.example', Authorization: `Bearer ${t}` })
    expect(r.status).toBe(403)
    expectNoCors(r)
  })
  it('treats look-alike origins as foreign', async () => {
    const t = appToken(PRIMARY)
    for (const origin of [
      'capacitor://localhost.evil.example',
      'Capacitor://localhost',
      'capacitor://LOCALHOST',
      'capacitor://localhost/',
      'capacitor://localhost:8080',
      'null',
      'ionic://localhost',
    ]) {
      const r = await call('GET', '/api/web/me', { Origin: origin, Authorization: `Bearer ${t}` })
      expect(r.status, origin).toBe(403)
      expectNoCors(r)
    }
  })
  it('keeps the browser cookie path exactly as before', async () => {
    const r = await call('GET', '/api/web/me', { Cookie: browserCookie(PRIMARY) })
    expect(r.status).toBe(200)
    expectNoCors(r)
  })
})

describe('revoking locks the app out', () => {
  it('when every session of the chat is revoked (/app signout)', async () => {
    const t = appToken(PRIMARY)
    sessions.revokeAllWebSessions(PRIMARY)
    expect((await call('GET', '/api/web/me', fromApp(t))).status).toBe(401)
  })
  it('when that one session is revoked from Settings', async () => {
    const t = appToken(PRIMARY)
    const other = browserCookie(PRIMARY)
    const r = await call(
      'POST',
      '/api/web/sessions/revoke',
      { Cookie: other, 'Content-Type': 'application/json' },
      JSON.stringify({ idHash: idHashOf(t) })
    )
    expect(r.status).toBe(200)
    expect((await call('GET', '/api/web/me', fromApp(t))).status).toBe(401)
  })
  it('when a browser signs out every other device', async () => {
    const t = appToken(PRIMARY)
    const other = browserCookie(PRIMARY)
    await call('POST', '/api/web/sessions/revoke', { Cookie: other, 'Content-Type': 'application/json' }, JSON.stringify({ others: true }))
    expect((await call('GET', '/api/web/me', fromApp(t))).status).toBe(401)
  })
  it('when the chat is lowered to limited', async () => {
    db.addAuthorizedChat('881', 'x', PRIMARY)
    db.setAuthorizedChatLevel('881', 'full')
    const t = appToken('881')
    expect((await call('GET', '/api/web/me', fromApp(t))).status).toBe(200)
    db.setAuthorizedChatLevel('881', 'limited')
    expect((await call('GET', '/api/web/me', fromApp(t))).status).toBe(401)
    expect(sessions.listWebSessions('881')).toHaveLength(0)
  })
  it('when the chat is no longer authorized', async () => {
    db.addAuthorizedChat('880', 'x', PRIMARY)
    db.setAuthorizedChatLevel('880', 'full')
    const t = appToken('880')
    expect((await call('GET', '/api/web/me', fromApp(t))).status).toBe(200)
    db.removeAuthorizedChat('880')
    expect((await call('GET', '/api/web/me', fromApp(t))).status).toBe(401)
  })
})

describe('session routes from the app', () => {
  it('exchange a link for a token in the body, with no cookie', async () => {
    const { token: link } = sessions.mintWebLink(PRIMARY)
    const r = await call('POST', '/api/web/session', fromApp(undefined, { 'Content-Type': 'application/json' }), JSON.stringify({ token: link }))
    expect(r.status).toBe(200)
    expectAppCors(r)
    expect(r.headers['set-cookie']).toBeUndefined()
    const j = JSON.parse(r.body) as { ok: boolean; token: string; expiresAt: number }
    expect(j.ok).toBe(true)
    expect(j.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(j.expiresAt).toBeGreaterThan(Date.now())
    expect((await call('GET', '/api/web/me', fromApp(j.token))).status).toBe(200)
    const listed = sessions.listWebSessions(PRIMARY).find((s) => s.idHash === idHashOf(j.token))
    expect(listed).toMatchObject({ kind: 'app', label: 'Havn app (iPhone)' })
  })
  it('refuse a used link with CORS so the app can say so', async () => {
    const { token: link } = sessions.mintWebLink(PRIMARY)
    sessions.exchangeWebLink(link, 'x')
    const r = await call('POST', '/api/web/session', fromApp(undefined, { 'Content-Type': 'application/json' }), JSON.stringify({ token: link }))
    expect(r.status).toBe(401)
    expectAppCors(r)
    expect(JSON.parse(r.body).error).toBe('invalid_link')
  })
  it('leave the browser exchange as it was: cookie, no token in the body', async () => {
    const { token: link } = sessions.mintWebLink(PRIMARY)
    const r = await call('POST', '/api/web/session', { 'Content-Type': 'application/json' }, JSON.stringify({ token: link }))
    expect(r.status).toBe(200)
    expect(String(r.headers['set-cookie'])).toMatch(/^havn_web=/)
    expect(JSON.parse(r.body)).toEqual({ ok: true })
  })
  it('sign out with no cookie and lock the token out', async () => {
    const t = appToken(PRIMARY)
    const r = await call('POST', '/api/web/signout', fromApp(t, { 'Content-Type': 'application/json' }), '{}')
    expect(r.status).toBe(200)
    expect(r.headers['set-cookie']).toBeUndefined()
    expect((await call('GET', '/api/web/me', fromApp(t))).status).toBe(401)
  })
  it('revoke their own session from Settings with no cookie', async () => {
    const t = appToken(PRIMARY)
    const r = await call(
      'POST',
      '/api/web/sessions/revoke',
      fromApp(t, { 'Content-Type': 'application/json' }),
      JSON.stringify({ idHash: idHashOf(t) })
    )
    expect(r.status).toBe(200)
    expect(r.headers['set-cookie']).toBeUndefined()
  })
})

describe('hello', () => {
  it('answers without credentials with the API levels and the box version only', async () => {
    const r = await call('GET', '/api/web/hello')
    expect(r.status).toBe(200)
    expect(JSON.parse(r.body)).toEqual({ webApi: 1, minWebApi: 1, version: updater.getBootVersion() })
  })
  it('still refuses a foreign origin', async () => {
    const r = await call('GET', '/api/web/hello', { Origin: 'https://evil.example' })
    expect(r.status).toBe(403)
    expectNoCors(r)
  })
  it('carries CORS for the app', async () => {
    const r = await call('GET', '/api/web/hello', { Origin: APP, 'Sec-Fetch-Site': 'cross-site' })
    expect(r.status).toBe(200)
    expectAppCors(r)
  })
})

describe('open streams', () => {
  it('stop delivering once the session is revoked (Codex review)', async () => {
    const web = await import('../src/web/http.js')
    const { openSse } = await import('../src/web/respond.js')
    let next: (() => void) | null = null
    const off = web.registerWebRoutes([
      {
        method: 'GET',
        pattern: /^\/api\/web\/_probe_stream$/,
        auth: true,
        handler(ctx) {
          const sse = openSse(ctx.res, { heartbeatMs: 0 })
          sse.writeEvent('one', {})
          next = () => sse.writeEvent('two', {})
        },
      },
    ])
    const t = appToken(PRIMARY)
    const chunks: string[] = []
    const ended = new Promise<void>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: '/api/web/_probe_stream', headers: fromApp(t) }, (res) => {
        res.on('data', (c) => chunks.push(String(c)))
        res.on('end', resolve)
        res.on('close', resolve)
      })
      req.on('error', reject)
      req.end()
    })
    for (let i = 0; i < 50 && !chunks.join('').includes('event: one'); i++) await new Promise((r) => setTimeout(r, 20))
    expect(chunks.join('')).toContain('event: one')
    sessions.revokeAllWebSessions(PRIMARY)
    await new Promise((r) => setTimeout(r, 1100))
    next!()
    await ended
    expect(chunks.join('')).not.toContain('event: two')
    off()
  })
})

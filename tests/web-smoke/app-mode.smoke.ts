/**
 * The web app inside the Havn iPhone app (ADO #217), in a real Chromium against
 * the real web layer.
 *
 * In the app the page comes from the app bundle (capacitor://localhost) and the
 * box is another site. Chromium cannot load a capacitor:// page, so the bundle
 * is served here from a stand-in site, https://app.test, straight from
 * public/app on disk. Every request the page makes to the box is passed on
 * with the app's Origin, capacitor://localhost, so the box answers exactly as
 * it answers the app; the box's CORS answer is checked and then pointed at the
 * stand-in site so Chromium accepts it. Nothing else is changed. The native
 * side (window.__havnApp and the havn message handler) is a stand-in too.
 *
 * Playwright answers the CORS preflight for routed requests itself, so the
 * box's own preflight answer is proven in tests/web-app-origin.test.ts, and
 * in WKWebView on the simulator in the app half.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { prepareEnv, startSmokeServer, expectLoc, type SmokeServer } from './harness.js'

vi.mock('../../src/config.js', async (orig) => ({
  ...(await orig<typeof import('../../src/config.js')>()),
  PRIMARY_CHAT_ID: '4242',
}))

const ARTIFACTS = process.env['SMOKE_ARTIFACTS']
if (ARTIFACTS) mkdirSync(ARTIFACTS, { recursive: true })

const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'app')
const PAGE_SITE = 'https://app.test'
const APP_ORIGIN = 'capacitor://localhost'
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }

let srv: SmokeServer
let browser: Browser
const store = prepareEnv()

beforeAll(async () => {
  srv = await startSmokeServer(store)
  browser = await chromium.launch()
})
afterAll(async () => {
  await browser?.close()
  await srv?.close()
})

async function shot(page: Page, name: string): Promise<void> {
  if (!ARTIFACTS) return
  await page.waitForTimeout(350)
  await page.screenshot({ path: join(ARTIFACTS, 'app-mode-' + name + '.png'), fullPage: false })
}

let nextClient = 100

/** Trade a fresh one-time link for an app token, the way the app's native code does. */
async function appToken(): Promise<string> {
  const link = srv.signInLink()
  const token = decodeURIComponent(link.split('#token=')[1]!)
  const res = await fetch(srv.base + '/api/web/session', {
    method: 'POST',
    headers: { Origin: APP_ORIGIN, 'Content-Type': 'application/json', 'X-Forwarded-For': '10.40.0.' + nextClient++ },
    body: JSON.stringify({ token }),
  })
  const body = (await res.json()) as { token?: string }
  if (!body.token) throw new Error('no app token: ' + JSON.stringify(body))
  return body.token
}

interface Seen {
  method: string
  path: string
  status: number
  auth: string
  cookie: string
  allowOrigin: string
}

interface AppPage {
  ctx: BrowserContext
  page: Page
  seen: Seen[]
  /** What the page told the app through its message handler. */
  told(): Promise<unknown[]>
  /** Let the paths in hangPaths answer again (ADO #220). */
  release(): void
  close(): Promise<void>
}

async function openApp(
  token: string,
  opts: { box?: string; failPaths?: string[]; hangPaths?: string[]; browser?: Browser; before?: (ctx: BrowserContext) => Promise<void> } = {},
): Promise<AppPage> {
  const box = opts.box ?? srv.base
  // Paths that take the connection and never answer, as a frozen box does, until release().
  const hanging = new Set(opts.hangPaths ?? [])
  let release = () => {}
  const released = new Promise<void>((r) => (release = r))
  const ctx = await (opts.browser ?? browser).newContext({ viewport: { width: 1360, height: 860 } })
  const seen: Seen[] = []
  const client = '10.40.1.' + nextClient++

  // The app bundle: files from public/app, nothing from the box.
  await ctx.route(PAGE_SITE + '/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    const rel = normalize(path.replace(/^\/app\/?/, '') || 'index.html')
    if (rel.startsWith('..')) return route.fulfill({ status: 404 })
    try {
      const body = readFileSync(join(APP_DIR, rel))
      await route.fulfill({ status: 200, body, headers: { 'content-type': TYPES[extname(rel)] ?? 'application/octet-stream' } })
    } catch {
      await route.fulfill({ status: 404 })
    }
  })

  // The box: passed on as the app sends it.
  await ctx.route(srv.base + '/**', async (route) => {
    const req = route.request()
    // A request that never reaches the box, as on a dropped connection.
    if (opts.failPaths?.includes(new URL(req.url()).pathname)) return route.abort('failed')
    if (hanging.has(new URL(req.url()).pathname)) {
      await released
      // The page has given up on it by now; there is nothing left to answer.
      return route.abort('failed').catch(() => {})
    }
    const headers = { ...req.headers(), origin: APP_ORIGIN, 'x-forwarded-for': client }
    const res = await route.fetch({ headers })
    const out = res.headers()
    seen.push({
      method: req.method(),
      path: new URL(req.url()).pathname,
      status: res.status(),
      auth: req.headers()['authorization'] ?? '',
      cookie: req.headers()['cookie'] ?? '',
      allowOrigin: out['access-control-allow-origin'] ?? '',
    })
    if (out['access-control-allow-origin'] === APP_ORIGIN) out['access-control-allow-origin'] = PAGE_SITE
    await route.fulfill({ response: res, headers: out })
  })

  await ctx.addInitScript(
    ({ box, token }) => {
      const told: unknown[] = []
      ;(window as unknown as { __told: unknown[] }).__told = told
      ;(window as unknown as { __havnApp: unknown }).__havnApp = { version: '1.0', box, token }
      ;(window as unknown as { webkit: unknown }).webkit = { messageHandlers: { havn: { postMessage: (m: unknown) => told.push(m) } } }
    },
    { box, token },
  )
  // Routes added here win over the two above (Playwright tries the newest first).
  if (opts.before) await opts.before(ctx)
  const page = await ctx.newPage()
  if (process.env['SMOKE_DEBUG']) page.on('console', (m) => console.log('[console]', m.text()))
  await page.goto(PAGE_SITE + '/app/index.html')
  return {
    ctx,
    page,
    seen,
    told: () => page.evaluate(() => (window as unknown as { __told: unknown[] }).__told),
    release() {
      hanging.clear()
      release()
    },
    async close() {
      await ctx.unrouteAll({ behavior: 'ignoreErrors' })
      await ctx.close()
    },
  }
}

async function bearerWorks(token: string): Promise<number> {
  const res = await fetch(srv.base + '/api/web/me', { headers: { Origin: APP_ORIGIN, Authorization: 'Bearer ' + token } })
  return res.status
}

describe('web app inside the iPhone app (ADO #217)', () => {
  it('opens from the bundle signed in, chats, and every box call carries the token and no cookie', async () => {
    const token = await appToken()
    const app = await openApp(token)
    const { page, seen } = app
    await page.locator('#app').waitFor({ state: 'visible', timeout: 10_000 })
    await expectLoc(page.locator('#brand-name')).not.toHaveText('')
    await page.locator('#input').fill('hello from the app smoke-app-chat')
    await page.locator('#send').click()
    await expectLoc(page.locator('#messages .msg.assistant').last()).toContainText('Stub reply for smoke-app-chat')
    await shot(page, '01-chat')

    const box = seen.filter((s) => s.path.startsWith('/api/web/'))
    expect(box.length).toBeGreaterThan(5)
    for (const s of box) {
      if (s.method === 'OPTIONS') continue
      expect(s.auth, s.method + ' ' + s.path).toBe('Bearer ' + token)
      expect(s.cookie, s.path).toBe('')
      expect(s.allowOrigin, s.path).toBe(APP_ORIGIN)
    }
    expect(box.some((s) => s.path.endsWith('/chat') && s.status === 200)).toBe(true)
    if (process.env['SMOKE_DEBUG']) console.log('[preflights through the route]', box.filter((s) => s.method === 'OPTIONS').length)
    // Nothing of the page came from the box.
    expect(seen.some((s) => !s.path.startsWith('/api/web/'))).toBe(false)
    await app.close()
  })

  it('shows pictures and PDFs from memory, never as box addresses, and text as before', async () => {
    const app = await openApp(await appToken())
    const { page } = app
    await page.locator('#app').waitFor({ state: 'visible', timeout: 10_000 })
    if ((await page.locator('#open-right').getAttribute('aria-pressed')) !== 'true') await page.locator('#open-right').click()
    const tree = page.locator('#tree')
    const viewer = page.locator('#preview')

    await tree.getByRole('button', { name: 'hello.md' }).click()
    await expectLoc(viewer.locator('#preview-body h1')).toContainText('Hello from the fixture')

    await tree.getByRole('button', { name: 'pic.png' }).click()
    await page.waitForFunction(() => {
      const img = document.querySelector('#preview-body img') as HTMLImageElement | null
      return Boolean(img && img.src.startsWith('blob:') && img.naturalWidth === 1)
    })
    await shot(page, '02-picture')

    await tree.getByRole('button', { name: 'doc.pdf' }).click()
    await expectLoc(viewer.locator('#preview-body iframe[src^="blob:"]')).toBeVisible()
    expect(await page.locator('#preview-body iframe[src*="/api/web/"]').count()).toBe(0)
    expect(await page.locator('#preview-download').getAttribute('href')).toBe('#')

    // Download fetches with the token and saves the bytes under the file's name.
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#preview-download').click()])
    expect(download.suggestedFilename()).toBe('doc.pdf')
    expect(readFileSync((await download.path())!, 'utf-8')).toContain('%PDF-1.1')
    await app.close()
  })

  async function openDevices(page: Page): Promise<void> {
    await page.locator('#app').waitFor({ state: 'visible', timeout: 10_000 })
    await page.locator('#open-settings').click()
    await page.locator('#settings').getByText('Signed-in devices', { exact: true }).first().click()
    await expectLoc(page.locator('#devices')).toContainText('Havn app (iPhone)')
  }

  it('Settings > Sign out asks first, ends the token on the box and tells the app (ADO #218)', async () => {
    const token = await appToken()
    const app = await openApp(token)
    const { page, told } = app
    await openDevices(page)
    await shot(page, '03-devices')
    const asked: string[] = []
    page.once('dialog', (d) => {
      asked.push(d.type() + ': ' + d.message())
      void d.accept()
    })
    await page.locator('#dev-signout').click()
    await page.locator('#signin').waitFor({ state: 'visible' })
    expect(asked).toEqual([expect.stringMatching(/^confirm: Sign out of 127\.0\.0\.1:\d+\?/)])
    expect(await told()).toEqual([{ action: 'signOut', told: true }])
    expect(await bearerWorks(token)).toBe(401)
    await app.close()
  })

  it('Cancel on the Sign out question changes nothing (ADO #218)', async () => {
    const token = await appToken()
    const app = await openApp(token)
    const { page, told, seen } = app
    await openDevices(page)
    page.once('dialog', (d) => void d.dismiss())
    await page.locator('#dev-signout').click()
    await page.waitForTimeout(300)
    expect(await page.locator('#signin').isVisible()).toBe(false)
    expect(await told()).toEqual([])
    expect(seen.some((s) => s.path === '/api/web/signout')).toBe(false)
    expect(await bearerWorks(token)).toBe(200)
    await app.close()
  })

  it('a Sign out the box never hears still signs the phone out, and says the box was not told (ADO #218)', async () => {
    const token = await appToken()
    const app = await openApp(token, { failPaths: ['/api/web/signout'] })
    const { page, told } = app
    await openDevices(page)
    page.once('dialog', (d) => void d.accept())
    await page.locator('#dev-signout').click()
    await page.locator('#signin').waitFor({ state: 'visible' })
    await expectLoc(page.locator('#signin-note')).toContainText('Signed out on this phone.')
    expect(await told()).toEqual([{ action: 'signOut', told: false }])
    // The box never heard it: the token still works there until it expires.
    expect(await bearerWorks(token)).toBe(200)
    await shot(page, '06-signout-not-told')
    await app.close()
  })

  it('a second tap while the box is slow asks nothing more and signs out once (ADO #218)', async () => {
    const token = await appToken()
    const app = await openApp(token, { hangPaths: ['/api/web/signout'] })
    const { page, told } = app
    await openDevices(page)
    let asked = 0
    page.on('dialog', (d) => {
      asked++
      void d.accept()
    })
    await page.locator('#dev-signout').click()
    await expectLoc(page.locator('#dev-note')).toContainText('Signing out...')
    expect(await page.locator('#dev-signout').isDisabled()).toBe(true)
    await page.evaluate(() => document.getElementById('dev-signout')!.click())
    await page.locator('#signin').waitFor({ state: 'visible', timeout: 15_000 })
    expect(asked).toBe(1)
    expect(await told()).toEqual([{ action: 'signOut', told: false }])
    app.release()
    await app.close()
  }, 30_000)

  it('a sign-out from elsewhere locks the app out at its next call', async () => {
    const token = await appToken()
    const app = await openApp(token)
    const { page, told } = app
    await page.locator('#app').waitFor({ state: 'visible', timeout: 10_000 })
    // Another device signs out every other device.
    const other = await appToken()
    const res = await fetch(srv.base + '/api/web/sessions/revoke', {
      method: 'POST',
      headers: { Origin: APP_ORIGIN, Authorization: 'Bearer ' + other, 'Content-Type': 'application/json' },
      body: JSON.stringify({ others: true }),
    })
    expect(res.status).toBe(200)
    expect(await bearerWorks(token)).toBe(401)
    // The next calls the page makes (opening Settings asks the box for several things) are refused.
    // Pressed from the page itself: the page hides the button as the refusals land, which
    // Playwright's pointer click reads as a click that never finished.
    await page.evaluate(() => document.getElementById('open-settings')!.click())
    await page.locator('#signin').waitFor({ state: 'visible' })
    expect(await told()).toEqual([{ action: 'signedOut' }])
    await shot(page, '04-revoked')
    await app.close()
  })

  it('a box it cannot reach offers Try again and keeps the token', async () => {
    const token = await appToken()
    // A loopback port with nothing on it.
    const app = await openApp(token, { box: 'http://127.0.0.1:9' })
    const { page, told } = app
    await page.locator('#signin').waitFor({ state: 'visible', timeout: 10_000 })
    await expectLoc(page.locator('#signin-note')).toContainText('Cannot reach your assistant')
    await expectLoc(page.locator('#signin-retry')).toBeVisible()
    await expectLoc(page.locator('#signin-app-connect')).toBeHidden()
    expect(await told()).toEqual([])
    await shot(page, '05-unreachable')
    expect(await bearerWorks(token)).toBe(200)
    // Sign out works from here too: the phone forgets the box, which is not told (ADO #218).
    await expectLoc(page.locator('#signin-app-signout')).toBeVisible()
    page.once('dialog', (d) => void d.accept())
    await page.locator('#signin-app-signout').click()
    await expectLoc(page.locator('#signin-note')).toContainText('Signed out on this phone.')
    await expectLoc(page.locator('#signin-app-signout')).toBeHidden()
    expect(await told()).toEqual([{ action: 'signOut', told: false }])
    await app.close()
  })

  it('a box that takes the connection but never answers shows Try again within 15 seconds (ADO #220)', async () => {
    const token = await appToken()
    const started = Date.now()
    const app = await openApp(token, { hangPaths: ['/api/web/me'] })
    const { page, told } = app
    await page.locator('#signin-retry').waitFor({ state: 'visible', timeout: 15_000 })
    const took = Date.now() - started
    expect(took).toBeLessThan(15_000)
    // The logo stays up while the box might still answer.
    expect(took).toBeGreaterThan(8_000)
    await expectLoc(page.locator('#signin-note')).toContainText('Cannot reach your assistant')
    await expectLoc(page.locator('#signin-app-connect')).toBeHidden()
    // A box that does not answer is not a sign-out: the app keeps its token.
    expect(await told()).toEqual([])
    await shot(page, '06-no-answer')
    // Once the box answers, Try again opens the app with the same token.
    app.release()
    await page.locator('#signin-retry').click()
    await page.locator('#app').waitFor({ state: 'visible', timeout: 10_000 })
    expect(await told()).toEqual([])
    expect(await bearerWorks(token)).toBe(200)
    await app.close()
  }, 40_000)

  // ADO #214. A real WebRTC call: the box's voice route is answered by a second
  // peer in another tab standing in for the voice service, which says
  // session.started over the call's data channel, as the real one does. The
  // app's keep-awake plugin is a stand-in that records what it is told.
  it('keeps the screen on while a voice call is on, and lets it sleep when it ends or drops (ADO #214)', async () => {
    const callBrowser = await chromium.launch({
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    })
    let service: Page | null = null
    try {
      const token = await appToken()
      let sessions = 0
      let answerAfterMs = 0
      const app = await openApp(token, {
        browser: callBrowser,
        before: async (ctx) => {
          service = await ctx.newPage()
          await ctx.addInitScript(() => {
            const log: string[] = []
            ;(window as unknown as { __awake: string[] }).__awake = log
            ;(window as unknown as { Capacitor: unknown }).Capacitor = {
              Plugins: { KeepAwake: { keepAwake: async () => void log.push('on'), allowSleep: async () => void log.push('off') } },
            }
          })
          // The box offers voice chat (this smoke box has no OpenAI key).
          await ctx.route(srv.base + '/api/web/me', async (route) => {
            const res = await route.fetch({ headers: { ...route.request().headers(), origin: APP_ORIGIN } })
            const me = { ...(await res.json()), voiceChat: true }
            await route.fulfill({ status: 200, json: me, headers: { 'access-control-allow-origin': PAGE_SITE } })
          })
          await ctx.route(/\/api\/web\/conversations\/[^/]+\/voice$/, async (route) => {
            if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': PAGE_SITE, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST' } })
            const { sdp } = route.request().postDataJSON() as { sdp: string }
            if (answerAfterMs) await new Promise((r) => setTimeout(r, answerAfterMs))
            const answer = await service!.evaluate(async (offer: string) => {
              const w = window as unknown as { pc?: RTCPeerConnection; dc?: RTCDataChannel }
              w.pc?.close()
              const pc = new RTCPeerConnection()
              w.pc = pc
              pc.ondatachannel = (e) => {
                w.dc = e.channel
                e.channel.onopen = () => e.channel.send(JSON.stringify({ type: 'session.started' }))
              }
              await pc.setRemoteDescription({ type: 'offer', sdp: offer })
              await pc.setLocalDescription(await pc.createAnswer())
              if (pc.iceGatheringState !== 'complete') {
                await new Promise<void>((r) => {
                  const t = setTimeout(r, 3000)
                  pc.onicegatheringstatechange = () => pc.iceGatheringState === 'complete' && (clearTimeout(t), r())
                })
              }
              return pc.localDescription!.sdp
            }, sdp)
            sessions++
            await route.fulfill({ status: 200, json: { sessionId: 'call-' + sessions, sdp: answer }, headers: { 'access-control-allow-origin': PAGE_SITE } })
          })
          await ctx.route(srv.base + '/api/web/voice/**', async (route) => {
            if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': PAGE_SITE, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST' } })
            await route.fulfill({ status: 200, json: { finished: true, added: 0 }, headers: { 'access-control-allow-origin': PAGE_SITE } })
          })
        },
      })
      const { page } = app
      const awake = () => page.evaluate(() => (window as unknown as { __awake: string[] }).__awake.slice())
      await page.locator('#app').waitFor({ state: 'visible', timeout: 10_000 })
      // The page loads with normal sleep.
      expect(await awake()).toEqual(['off'])

      // Call 1: connect, go live, End.
      await page.locator('#call').click()
      await page.locator('#call.live').waitFor({ timeout: 15_000 })
      expect(await awake()).toEqual(['off', 'on'])
      await shot(page, 'voice-live')
      await page.locator('#call-end').click()
      await page.locator('#call-bar').waitFor({ state: 'hidden', timeout: 10_000 })
      expect(await awake()).toEqual(['off', 'on', 'off'])

      // Call 2: live, then the voice service drops the line.
      await page.locator('#call').click()
      await page.locator('#call.live').waitFor({ timeout: 15_000 })
      expect((await awake()).at(-1)).toBe('on')
      await service!.evaluate(() => (window as unknown as { pc: RTCPeerConnection }).pc.close())
      await page.locator('#call-bar').waitFor({ state: 'hidden', timeout: 15_000 })
      expect((await awake()).at(-1)).toBe('off')
      await expectLoc(page.locator('#composer-note')).toContainText('dropped')

      // Call 3: cancelled while connecting.
      const before = (await awake()).length
      answerAfterMs = 2000 // the voice service is slow to answer this one
      await page.locator('#call').click()
      await page.locator('#call.working').waitFor({ timeout: 5_000 })
      await page.locator('#call').click()
      await page.locator('#call-bar').waitFor({ state: 'hidden', timeout: 15_000 })
      expect((await awake()).slice(before)).toEqual(['on', 'off'])
      // Never told twice in a row: only changes reach the plugin.
      const log = await awake()
      for (let i = 1; i < log.length; i++) expect(log[i]).not.toBe(log[i - 1])
      await app.close()
    } finally {
      await callBrowser.close()
    }
  }, 60_000)
})

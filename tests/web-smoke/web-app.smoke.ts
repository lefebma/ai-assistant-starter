/**
 * Real-user smoke suite for the web app (/app).
 *
 * A real Chromium drives the real page against the real web layer, on a random
 * loopback port with a temp store and a stub model. See docs/feature-map.md for
 * the names used below and docs/web-smoke.md for what is and is not stubbed.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { prepareEnv, startSmokeServer, expectLoc, type SmokeServer } from './harness.js'

// PRIMARY_CHAT_ID normally comes from .env, which this suite never reads.
vi.mock('../../src/config.js', async (orig) => ({
  ...(await orig<typeof import('../../src/config.js')>()),
  PRIMARY_CHAT_ID: '4242',
}))

const ARTIFACTS = process.env['SMOKE_ARTIFACTS']
if (ARTIFACTS) mkdirSync(ARTIFACTS, { recursive: true })

let srv: SmokeServer
let browser: Browser
const store = prepareEnv()

// One finished voice call today (180 s = 3 min = $0.15), the way a call leaves it behind.
function seedVoiceCall(): void {
  const dir = join(store, 'voice-transcripts', '4242')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'smoke-call.md'),
    `# Voice call\n\n- Started: ${new Date().toISOString()}\n- Seconds: 180\n- 0 backend lookups\n- Session: smoke\n\n**User:** hello there from the smoke test\n\n**Assistant:** hi\n`,
  )
}

beforeAll(async () => {
  seedVoiceCall()
  srv = await startSmokeServer(store)
  browser = await chromium.launch()
})
afterAll(async () => {
  await browser?.close()
  await srv?.close()
})

async function shot(page: Page, name: string): Promise<void> {
  if (ARTIFACTS) await page.waitForTimeout(350) // let fade-ins finish
  if (ARTIFACTS) await page.screenshot({ path: join(ARTIFACTS, name + '.png'), fullPage: false })
}

// The link exchange allows a handful of attempts per client address per window
// (on purpose). Behind the tunnel every browser has its own address through
// X-Forwarded-For, which a loopback client may set, so each browser profile
// here gets one and the suite never trips the limiter it is not testing.
let nextClient = 1
async function newBrowser(): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 } })
  await ctx.setExtraHTTPHeaders({ 'x-forwarded-for': '10.20.30.' + nextClient++ })
  return ctx
}

/** A new browser profile signed in through a one-time link, like a real first visit. */
async function signedIn(): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await newBrowser()
  const page = await ctx.newPage()
  if (process.env['SMOKE_DEBUG']) {
    page.on('console', (m) => console.log('[console]', m.text()))
    page.on('response', (r) => r.status() >= 400 && console.log('[http]', r.status(), r.url()))
  }
  await page.goto(srv.signInLink())
  try {
    await page.locator('#app').waitFor({ state: 'visible', timeout: 10_000 })
  } catch (err) {
    throw new Error('page never reached the app: ' + (await page.locator('body').innerText()).slice(0, 300) + ' | ' + String(err))
  }
  return { ctx, page }
}

async function send(page: Page, text: string): Promise<void> {
  await page.locator('#input').fill(text)
  await page.locator('#send').click()
}

describe('web app smoke', () => {
  it('signs in with the one-time link, and the link cannot be reused', async () => {
    const link = srv.signInLink()
    const ctx = await newBrowser()
    const page = await ctx.newPage()
    await page.goto(link)
    await page.locator('#app').waitFor({ state: 'visible' })
    // The token is scrubbed from the address bar straight away.
    expect(page.url()).not.toContain('token=')
    await expectLoc(page.locator('#brand-name')).not.toHaveText('')
    await shot(page, '01-signed-in')
    // The session survives a reload with no link.
    await page.reload()
    await page.locator('#app').waitFor({ state: 'visible' })

    // The same link in a fresh browser is refused.
    const ctx2 = await newBrowser()
    const page2 = await ctx2.newPage()
    await page2.goto(link)
    await page2.locator('#signin').waitFor({ state: 'visible' })
    await expectLoc(page2.locator('#signin-note')).toContainText('expired or was already used')
    await shot(page2, '02-link-reused')
    await ctx.close()
    await ctx2.close()
  })

  it('a box that never answers the first call shows Cannot reach and Try again within 15 seconds (ADO #220)', async () => {
    const { ctx, page: first } = await signedIn()
    await first.close()
    let release = () => {}
    const released = new Promise<void>((r) => (release = r))
    await ctx.route(srv.base + '/api/web/me', async (route) => {
      await released
      await route.abort('failed').catch(() => {})
    })
    const page = await ctx.newPage()
    const started = Date.now()
    await page.goto(srv.base + '/app')
    await page.locator('#signin-retry').waitFor({ state: 'visible', timeout: 15_000 })
    expect(Date.now() - started).toBeLessThan(15_000)
    await expectLoc(page.locator('#signin-note')).toContainText('Cannot reach your assistant')
    await shot(page, 'no-answer')
    // The box answers again: Try again opens the app on the same session.
    release()
    await ctx.unroute(srv.base + '/api/web/me')
    await page.locator('#signin-retry').click()
    await page.locator('#app').waitFor({ state: 'visible', timeout: 10_000 })
    await ctx.close()
  }, 40_000)

  it('a new link pasted while the first call hangs signs in, and the old call giving up does not undo it (ADO #220)', async () => {
    const ctx = await newBrowser()
    let hang = true
    await ctx.route(srv.base + '/api/web/me', async (route) => {
      if (!hang) return route.continue()
      await new Promise((r) => setTimeout(r, 20_000))
      await route.abort('failed').catch(() => {})
    })
    const page = await ctx.newPage()
    await page.goto(srv.base + '/app')
    await page.waitForTimeout(1_000)
    // The box answers again and a fresh link arrives in the address while the first call still hangs.
    hang = false
    await page.goto(srv.signInLink())
    await page.locator('#app').waitFor({ state: 'visible', timeout: 10_000 })
    // Past the first call's limit: the app is still open, no Cannot reach on top of it.
    await page.waitForTimeout(13_000)
    await expectLoc(page.locator('#app')).toBeVisible()
    await expectLoc(page.locator('#signin')).toBeHidden()
    await ctx.close()
  }, 45_000)

  it('Try again after a link whose exchange got no answer signs in with that same link (v1.109.2)', async () => {
    const ctx = await newBrowser()
    let hang = true
    await ctx.route(srv.base + '/api/web/session', async (route) => {
      if (!hang) return route.continue()
      await new Promise((r) => setTimeout(r, 14_000))
      await route.abort('failed').catch(() => {})
    })
    const page = await ctx.newPage()
    await page.goto(srv.signInLink())
    await page.locator('#signin-retry').waitFor({ state: 'visible', timeout: 15_000 })
    await expectLoc(page.locator('#signin-note')).toContainText('Cannot reach your assistant')
    // The link is gone from the address, but Try again still has it.
    expect(page.url()).not.toContain('token=')
    hang = false
    await page.locator('#signin-retry').click()
    await page.locator('#app').waitFor({ state: 'visible', timeout: 10_000 })
    await ctx.close()
  }, 40_000)

  it('a link opened while a proxy answers 502 for the box says Cannot reach, not expired, and works once the box is back (v1.109.2)', async () => {
    const ctx = await newBrowser()
    let down = true
    const badGateway = async (route: Route) => {
      if (!down) return route.continue()
      await route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' })
    }
    await ctx.route(srv.base + '/api/web/session', badGateway)
    await ctx.route(srv.base + '/api/web/me', badGateway)
    const page = await ctx.newPage()
    await page.goto(srv.signInLink())
    await page.locator('#signin-retry').waitFor({ state: 'visible', timeout: 10_000 })
    await expectLoc(page.locator('#signin-note')).toContainText('Cannot reach your assistant')
    await expectLoc(page.locator('#signin-note')).not.toContainText('expired')
    down = false
    await page.locator('#signin-retry').click()
    await page.locator('#app').waitFor({ state: 'visible', timeout: 10_000 })
    await ctx.close()
  }, 30_000)

  it('shows Sign in with no session', async () => {
    const ctx = await newBrowser()
    const page = await ctx.newPage()
    await page.goto(srv.base + '/app')
    await page.locator('#signin').waitFor({ state: 'visible' })
    await expectLoc(page.locator('#app')).toBeHidden()
    await ctx.close()
  })

  it('sends a message and shows the reply', async () => {
    const { ctx, page } = await signedIn()
    await send(page, 'hello smoke-chat-1')
    await expectLoc(page.locator('#messages .msg.user').first()).toContainText('smoke-chat-1')
    await expectLoc(page.locator('#messages .msg.assistant').last()).toContainText('Stub reply for smoke-chat-1')
    await shot(page, '03-chat-reply')
    // The chat appears in the sidebar and survives a reload.
    await page.reload()
    await page.locator('#app').waitFor({ state: 'visible' })
    await page.locator('.chat-open').first().click()
    await expectLoc(page.locator('#messages')).toContainText('Stub reply for smoke-chat-1')
    await ctx.close()
  })

  it('recalls sent messages with Up and Down, and copies a past message', async () => {
    const { ctx, page } = await signedIn()
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'])
    // Words here are not reused by other scenarios: memory is shared, and a recalled
    // earlier message would change which smoke tag the stub model answers with.
    await send(page, 'alpha smoke-recall-1')
    await expectLoc(page.locator('#messages .msg.assistant').last()).toContainText('Stub reply for smoke-recall-1')
    await send(page, 'bravo smoke-recall-2')
    await expectLoc(page.locator('#messages .msg.assistant').last()).toContainText('Stub reply for smoke-recall-2')
    const input = page.locator('#input')
    await input.focus()
    await page.keyboard.press('ArrowUp')
    await expectLoc(input).toHaveValue('bravo smoke-recall-2')
    await page.keyboard.press('ArrowUp')
    await expectLoc(input).toHaveValue('alpha smoke-recall-1')
    await page.keyboard.press('ArrowDown')
    await expectLoc(input).toHaveValue('bravo smoke-recall-2')
    await page.keyboard.press('ArrowDown')
    await expectLoc(input).toHaveValue('')
    // Up inside multi-line text moves the cursor and does not recall.
    await input.fill('line one\nline two')
    await page.keyboard.press('ArrowUp')
    await expectLoc(input).toHaveValue('line one\nline two')
    await input.fill('')
    // Copy button: shown on hover, icon only, copies the full text, confirms with a tick and for screen readers.
    const mine = page.locator('#messages .msg.user').first()
    await mine.hover()
    const copy = mine.locator('.msg-copy')
    await expectLoc(copy).toBeVisible()
    expect(await copy.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThan(40)
    // The sent time appears with it, as a date and time (this message is minutes old).
    const stamp = mine.locator('.msg-time')
    await expectLoc(stamp).toBeVisible()
    expect(((await stamp.textContent()) || '').length).toBeGreaterThan(4)
    await shot(page, '03b-copy-button')
    await copy.click()
    await expectLoc(copy.locator('.sr-only')).toHaveText('Copied')
    expect(await copy.getAttribute('aria-label')).toBe('Copied')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('alpha smoke-recall-1')
    // The history survives a reload.
    await page.reload()
    await page.locator('#app').waitFor({ state: 'visible' })
    await page.locator('.chat-open').first().click()
    await expectLoc(page.locator('#messages')).toContainText('smoke-recall-2')
    await input.focus()
    await page.keyboard.press('ArrowUp')
    await expectLoc(input).toHaveValue('bravo smoke-recall-2')
    await ctx.close()
  })

  it('queues a message sent mid-reply, then runs it in order', async () => {
    const { ctx, page } = await signedIn()
    await send(page, 'HOLD smoke-first')
    await expectLoc(page.locator('#stop')).toBeVisible()
    await vi.waitFor(() => expect(srv.runtime.held).toBe(1))
    await send(page, 'smoke-second')
    const queued = page.locator('#messages .msg.user.queued')
    await expectLoc(queued).toHaveCount(1)
    await expectLoc(queued).toContainText('smoke-second')
    await expectLoc(queued.getByRole('button', { name: 'Edit' })).toBeVisible()
    await expectLoc(queued.getByRole('button', { name: /Remove/ })).toBeVisible()
    await shot(page, '04-queued')
    srv.runtime.releaseAll()
    await expectLoc(page.locator('#messages .msg.assistant').last()).toContainText('Stub reply for smoke-second')
    await expectLoc(page.locator('#messages .msg.user.queued')).toHaveCount(0)
    await expectLoc(page.locator('#messages .msg.assistant')).toHaveCount(2)
    await ctx.close()
  })

  it('removes a waiting message before it starts', async () => {
    const { ctx, page } = await signedIn()
    const before = srv.runtime.calls.length
    await send(page, 'HOLD smoke-keep')
    await vi.waitFor(() => expect(srv.runtime.held).toBe(1))
    await send(page, 'smoke-dropme')
    await page.locator('#messages .msg.user.queued').getByRole('button', { name: /Remove/ }).click()
    await expectLoc(page.locator('#messages .msg.user.queued')).toHaveCount(0)
    srv.runtime.releaseAll()
    await expectLoc(page.locator('#messages .msg.assistant').last()).toContainText('Stub reply for smoke-keep')
    await page.waitForTimeout(300)
    expect(srv.runtime.calls.slice(before).some((c) => c.message.includes('smoke-dropme'))).toBe(false)
    await ctx.close()
  })

  it('Stop ends the reply in progress', async () => {
    const { ctx, page } = await signedIn()
    await send(page, 'HOLD smoke-stopme')
    await vi.waitFor(() => expect(srv.runtime.held).toBe(1))
    await page.locator('#stop').click()
    await expectLoc(page.locator('#stop')).toBeHidden()
    await expectLoc(page.locator('#messages')).not.toContainText('Stub reply for smoke-stopme')
    await ctx.close()
  })

  it('shows the slash menu on "/" and runs a command', async () => {
    const { ctx, page } = await signedIn()
    await page.locator('#input').fill('/')
    const menu = page.locator('#cmd-menu')
    await expectLoc(menu).toBeVisible()
    await expectLoc(menu.locator('.cmd-item').first()).toBeVisible()
    await expectLoc(menu).toContainText('/newchat')
    await expectLoc(menu).toContainText('/cancel')
    await shot(page, '05-slash-menu')
    await page.locator('#input').fill('/decisions')
    await page.locator('#send').click()
    // A command answers from the app itself, not the model.
    await expectLoc(page.locator('#messages .msg.assistant').last()).toContainText(/decision/i)
    await ctx.close()
  })

  it('attaches a file in the tray, sends it, and can remove one before sending', async () => {
    const { ctx, page } = await signedIn()
    const dir = join(tmpdir(), 'fixture-attach-' + process.pid)
    mkdirSync(dir, { recursive: true })
    const keep = join(dir, 'report-smoke.txt')
    const toss = join(dir, 'discard-smoke.txt')
    writeFileSync(keep, 'quarterly numbers\n')
    writeFileSync(toss, 'not this one\n')
    await page.locator('#attach-input').setInputFiles([keep, toss])
    const tray = page.locator('#tray')
    await expectLoc(tray.locator('.tray-item')).toHaveCount(2)
    await expectLoc(tray.locator('.tray-item.uploading, .tray-item.failed')).toHaveCount(0)
    await page.getByRole('button', { name: 'Remove discard-smoke.txt' }).click()
    await expectLoc(tray.locator('.tray-item')).toHaveCount(1)
    await shot(page, '06-attachment-tray')
    await send(page, 'see attached smoke-attach')
    if (process.env['SMOKE_DEBUG']) { await page.waitForTimeout(2000); console.log('DBG', await page.locator('#messages').innerText(), await page.locator('#composer-note').innerText()) }
    await expectLoc(page.locator('#messages .msg.assistant').last()).toContainText('Stub reply for smoke-attach')
    await expectLoc(page.locator('#messages .msg.user').last()).toContainText('report-smoke.txt')
    expect(srv.runtime.calls.at(-1)!.message).toContain('report-smoke.txt')
    await expectLoc(tray).toBeHidden()
    await ctx.close()
  })

  it('files panel lists the folder, previews a file and closes the preview', async () => {
    const { ctx, page } = await signedIn()
    // Wide windows open the panel by default; narrow ones need the button.
    if ((await page.locator('#open-right').getAttribute('aria-pressed')) !== 'true') await page.locator('#open-right').click()
    const tree = page.locator('#tree')
    await expectLoc(tree.getByRole('button', { name: 'hello.md' })).toBeVisible()
    await expectLoc(tree.getByRole('button', { name: 'notes' })).toBeVisible()
    await tree.getByRole('button', { name: 'notes' }).click()
    await expectLoc(tree.getByRole('button', { name: 'todo.txt' })).toBeVisible()
    await tree.getByRole('button', { name: 'hello.md' }).click()
    await expectLoc(page.locator('#preview')).toBeVisible()
    await expectLoc(page.locator('#preview-name')).toHaveText(/hello\.md/)
    await expectLoc(page.locator('#preview-body')).toContainText('Hello from the fixture')
    await shot(page, '07-files-preview')
    await page.getByRole('button', { name: 'Back' }).click()
    await expectLoc(page.locator('#preview')).toBeHidden()
    // Nothing from the real checkout leaks in.
    await expectLoc(tree).not.toContainText('package.json')
    await ctx.close()
  })

  it('file viewer opens full page over the chat, renders each kind, and Back or Escape restores everything', async () => {
    const { ctx, page } = await signedIn()
    if ((await page.locator('#open-right').getAttribute('aria-pressed')) !== 'true') await page.locator('#open-right').click()
    const tree = page.locator('#tree')
    const viewer = page.locator('#preview')
    const refused: string[] = []
    page.on('console', (m) => { if (/Refused to|frame-src|X-Frame-Options/i.test(m.text())) refused.push(m.text()) })
    const box = page.locator('#input')
    await box.fill('half typed draft')
    await tree.getByRole('button', { name: 'notes' }).click()
    await expectLoc(tree.getByRole('button', { name: 'todo.txt' })).toBeVisible()

    // Markdown, full page: it covers the chat area and the chat box is out of reach.
    const hello = tree.getByRole('button', { name: 'hello.md' })
    await hello.click()
    await expectLoc(viewer).toBeVisible()
    await expectLoc(viewer.locator('#preview-body h1')).toContainText('Hello from the fixture')
    const main = await page.locator('main.centre').boundingBox()
    const vb = await viewer.boundingBox()
    expect(vb!.width).toBeGreaterThan(main!.width - 4)
    expect(vb!.height).toBeGreaterThan(main!.height - 4)
    await shot(page, '09-file-viewer-markdown')
    // Escape closes, focus returns to the clicked file, panel and draft untouched.
    await page.keyboard.press('Escape')
    await expectLoc(viewer).toBeHidden()
    expect(await page.evaluate(() => document.activeElement?.getAttribute('data-path'))).toBe('hello.md')
    await expectLoc(box).toHaveValue('half typed draft')
    await expectLoc(tree.getByRole('button', { name: 'todo.txt' })).toBeVisible()

    // Text.
    await tree.getByRole('button', { name: 'todo.txt' }).click()
    await expectLoc(viewer.locator('#preview-body pre')).toContainText('buy milk')
    await page.getByRole('button', { name: 'Back' }).click()
    await expectLoc(viewer).toBeHidden()

    // Image: loads from the raw URL and has real size.
    await tree.getByRole('button', { name: 'pic.png' }).click()
    const img = viewer.locator('#preview-body img')
    await expectLoc(img).toBeVisible()
    await page.waitForFunction(() => (document.querySelector('#preview-body img') as HTMLImageElement | null)?.naturalWidth === 1)
    await shot(page, '10-file-viewer-image')
    await page.keyboard.press('Escape')
    await expectLoc(viewer).toBeHidden()

    // PDF: framed from the raw URL, which the page is allowed to frame.
    await tree.getByRole('button', { name: 'doc.pdf' }).click()
    await expectLoc(viewer.locator('#preview-body iframe')).toBeVisible()
    const pdfHeaders = await page.evaluate(async () => {
      const r = await fetch('/api/web/files/raw?path=doc.pdf', { credentials: 'same-origin' })
      return { type: r.headers.get('content-type'), frame: r.headers.get('x-frame-options') }
    })
    expect(pdfHeaders).toEqual({ type: 'application/pdf', frame: 'SAMEORIGIN' })
    // The frame points at the raw URL and neither the page's CSP nor the file's headers refused it.
    await expectLoc(viewer.locator('#preview-body iframe[src*="/api/web/files/raw?path=doc.pdf"]')).toBeVisible()
    await page.waitForTimeout(300)
    expect(refused).toEqual([])
    await page.keyboard.press('Escape')

    // Too large: a clear state with a download link, no fetch of the body.
    await tree.getByRole('button', { name: 'huge.txt' }).click()
    await expectLoc(viewer.locator('#preview-body')).toContainText('too large to preview')
    await expectLoc(page.locator('#preview-download')).toBeVisible()
    await page.keyboard.press('Escape')

    // Other type: details plus a download link.
    await tree.getByRole('button', { name: 'blob.bin' }).click()
    await expectLoc(viewer.locator('#preview-body')).toContainText('Size: 4 B')
    await expectLoc(page.locator('#preview-download')).toBeVisible()
    await shot(page, '11-file-viewer-details')
    await page.getByRole('button', { name: 'Back' }).click()
    await expectLoc(viewer).toBeHidden()
    await expectLoc(box).toHaveValue('half typed draft')
    await ctx.close()
  })

  it('file viewer keeps Stop reachable, closes when another chat opens, and closes on sign-out', async () => {
    const { ctx, page } = await signedIn()
    if ((await page.locator('#open-right').getAttribute('aria-pressed')) !== 'true') await page.locator('#open-right').click()
    const viewer = page.locator('#preview')
    srv.runtime.releaseAll()
    // Two chats, so the left panel has somewhere to switch to.
    await send(page, 'hello smoke-vchat-a')
    await expectLoc(page.locator('#messages .msg.assistant')).toHaveCount(1)
    await page.reload()
    await page.locator('#app').waitFor({ state: 'visible' })
    if ((await page.locator('#open-right').getAttribute('aria-pressed')) !== 'true') await page.locator('#open-right').click()
    await send(page, 'hello smoke-vchat-b')
    await expectLoc(page.locator('#messages .msg.assistant')).toHaveCount(1)

    // A reply in progress: Stop must stay clickable while the viewer is open; the chat box must not.
    await send(page, 'HOLD smoke-vhold')
    await vi.waitFor(() => expect(srv.runtime.held).toBe(1))
    await expectLoc(page.locator('#stop')).toBeVisible()
    await page.locator('#tree').getByRole('button', { name: 'hello.md' }).click()
    await expectLoc(viewer).toBeVisible()
    expect(await page.locator('#input').evaluate((el) => !!el.closest('[inert]'))).toBe(true)
    expect(await page.locator('#stop').evaluate((el) => !!el.closest('[inert]'))).toBe(false)
    expect(await page.locator('#stop').evaluate((el) => {
      const r = el.getBoundingClientRect()
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('#stop') !== null
    })).toBe(true)
    await page.locator('#stop').click()
    await expectLoc(page.locator('#stop')).toBeHidden()
    srv.runtime.releaseAll()
    // The call bar sits outside the inert part too.
    expect(await page.locator('#call-bar').evaluate((el) => !!el.closest('[inert]'))).toBe(false)

    // Opening the same file again does not pull focus off where it is.
    await page.locator('#preview-download').focus()
    await page.locator('#tree').getByRole('button', { name: 'hello.md' }).click()
    await expectLoc(page.locator('#preview-body')).toContainText('Hello from the fixture')
    expect(await page.evaluate(() => document.activeElement?.id)).not.toBe('preview-close')

    // Opening another chat from the left panel closes the viewer.
    await page.locator('.chat-open').nth(1).click()
    await expectLoc(viewer).toBeHidden()
    expect(await page.locator('#input').evaluate((el) => !!el.closest('[inert]'))).toBe(false)

    // Sign-out closes it too.
    await page.locator('#tree').getByRole('button', { name: 'hello.md' }).click()
    await expectLoc(viewer).toBeVisible()
    await page.locator('#open-settings').click()
    await page.locator('#settings-nav [data-page="devices"]').click()
    await page.locator('#dev-signout').click()
    await page.locator('#signin').waitFor({ state: 'visible' })
    expect(await page.evaluate(() => (document.getElementById('preview') as HTMLElement).hidden)).toBe(true)
    await ctx.close()
  })

  it('settings opens on a page list, shows one page at a time, lists connections and signed-in devices, and closes', async () => {
    const { ctx, page } = await signedIn()
    await page.locator('#open-settings').click()
    const dlg = page.locator('#settings')
    await expectLoc(dlg).toBeVisible()
    const nav = dlg.locator('#settings-nav')
    await expectLoc(nav.locator('[aria-current="page"]')).toHaveText('General')
    await expectLoc(dlg.locator('#conn-title')).toBeHidden()
    await shot(page, '08-settings-general')
    await nav.locator('[data-page="connections"]').click()
    await expectLoc(dlg.locator('#conn-title')).toBeVisible()
    await expectLoc(dlg.locator('#dev-title')).toBeHidden()
    await shot(page, '08-settings')
    await nav.locator('[data-page="devices"]').click()
    await expectLoc(dlg.locator('#devices li').first()).toBeVisible()
    await expectLoc(dlg.locator('#conn-title')).toBeHidden()
    // Arrow keys move through the list.
    await page.keyboard.press('ArrowUp')
    await expectLoc(nav.locator('[aria-current="page"]')).not.toHaveText('Signed-in devices')
    await expectLoc(dlg.locator('#devices li').first()).toBeHidden()
    await page.locator('#settings-close').click()
    await expectLoc(dlg).toBeHidden()
    await ctx.close()
  })

  it('on a phone, a long settings page scrolls to its last button (ADO #225)', async () => {
    const { ctx, page } = await signedIn()
    await page.setViewportSize({ width: 393, height: 852 })
    await page.evaluate(() => document.getElementById('open-settings')!.click())
    await page.locator('#settings-nav [data-page="devices"]').click()
    await page.locator('#devices li').first().waitFor()
    // Many devices, as on an assistant used for a while.
    await page.evaluate(() => {
      const ul = document.getElementById('devices')!
      for (let i = 0; i < 30; i++) ul.append(ul.firstElementChild!.cloneNode(true))
    })
    const at = await page.evaluate(() => {
      const body = document.getElementById('settings-body')!
      body.scrollTop = body.scrollHeight
      const bottom = (id: string) => document.getElementById(id)!.getBoundingClientRect().bottom
      return { scrolled: body.scrollTop, button: bottom('dev-signout'), dialog: bottom('settings') }
    })
    expect(at.scrolled).toBeGreaterThan(0)
    expect(at.button).toBeLessThanOrEqual(at.dialog)
    await ctx.close()
  })

  it('Holiday mode (ADO #227): the switch, an end date and a keep box persist; turning off shows the welcome back', async () => {
    const { ctx, page } = await signedIn()
    await page.locator('#open-settings').click()
    const dlg = page.locator('#settings')
    await expectLoc(dlg.locator('#general-holiday-label')).toHaveText('Holiday mode')
    await expectLoc(dlg.locator('#general-holiday')).not.toBeChecked()
    await expectLoc(dlg.locator('#general-holiday-keep label')).toHaveCount(6)
    // One per line. Asked again until the layout settles: read the instant the boxes appear, they can all share one top.
    const lines = async () => new Set(await dlg.locator('#general-holiday-keep label').evaluateAll((ls) => ls.map((l) => Math.round(l.getBoundingClientRect().top)))).size
    await expect.poll(lines, { timeout: 5000 }).toBe(6)
    await dlg.locator('#holiday-keep-vip').check()
    await dlg.locator('#general-holiday-until').fill('2099-01-05')
    await dlg.locator('#general-holiday').check()
    await expectLoc(dlg.locator('#general-note')).toBeHidden()
    await dlg.locator('#general-holiday-label').scrollIntoViewIfNeeded()
    await shot(page, '08h-settings-holiday')
    await page.reload()
    await page.locator('#app').waitFor({ state: 'visible' })
    await page.locator('#open-settings').click()
    await expectLoc(dlg.locator('#general-holiday')).toBeChecked()
    await expectLoc(dlg.locator('#general-holiday-until')).toHaveValue('2099-01-05')
    await expectLoc(dlg.locator('#holiday-keep-vip')).toBeChecked()
    await expectLoc(dlg.locator('#holiday-keep-email')).not.toBeChecked()
    await dlg.locator('#general-holiday').uncheck()
    await expectLoc(dlg.locator('#general-note')).toContainText('Holiday mode is off. Welcome back.')
    await ctx.close()
  })

  it('Holiday mode: quick changes are saved one at a time, in order, so the last one made wins', async () => {
    const { ctx, page } = await signedIn()
    const reached: string[] = []
    let first = true
    // Turning it on is slow to reach the box; turning it off meanwhile must wait for it.
    await page.route('**/api/web/holiday', async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      const body = route.request().postData() ?? ''
      if (first && JSON.parse(body).on === true) {
        first = false
        await new Promise((r) => setTimeout(r, 800))
      }
      reached.push(body)
      await route.continue()
    })
    await page.locator('#open-settings').click()
    const dlg = page.locator('#settings')
    await dlg.locator('#general-holiday-until').fill('2099-01-05')
    await dlg.locator('#general-holiday').check()
    await dlg.locator('#general-holiday').uncheck()
    await expectLoc(dlg.locator('#general-note')).toContainText('Holiday mode is off. Welcome back.')
    expect(reached.map((b) => JSON.parse(b).on).filter((v) => v !== undefined)).toEqual([true, false])
    await page.unroute('**/api/web/holiday')
    await page.reload()
    await page.locator('#app').waitFor({ state: 'visible' })
    await page.locator('#open-settings').click()
    await expectLoc(dlg.locator('#general-holiday')).not.toBeChecked()
    await ctx.close()
  })

  it('Holiday mode: the welcome back stays when a keep box is ticked straight after turning it off', async () => {
    const { ctx, page } = await signedIn()
    await page.locator('#open-settings').click()
    const dlg = page.locator('#settings')
    await dlg.locator('#general-holiday').check()
    let held = true
    await page.route('**/api/web/holiday', async (route) => {
      const body = route.request().postData() ?? ''
      if (route.request().method() === 'POST' && held && body.includes('"on":false')) {
        held = false
        await new Promise((r) => setTimeout(r, 600))
      }
      await route.continue()
    })
    await dlg.locator('#general-holiday').uncheck()
    await dlg.locator('#holiday-keep-briefings').click() // flips it, whatever an earlier test left
    await expectLoc(dlg.locator('#general-note')).toContainText('Holiday mode is off. Welcome back.')
    await page.waitForTimeout(800) // the keep save has landed too
    await expectLoc(dlg.locator('#general-note')).toContainText('Holiday mode is off. Welcome back.')
    await page.unroute('**/api/web/holiday')
    await ctx.close()
  })

  it('Holiday mode: a refused save made before a good one does not leave its error on screen', async () => {
    const { ctx, page } = await signedIn()
    await page.locator('#open-settings').click()
    const dlg = page.locator('#settings')
    let refuse = true
    await page.route('**/api/web/holiday', async (route) => {
      if (route.request().method() === 'POST' && refuse) {
        refuse = false
        await new Promise((r) => setTimeout(r, 600))
        return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'bad_date', message: 'Pick a date that has not passed.' }) })
      }
      await route.continue()
    })
    await dlg.locator('#general-holiday-until').fill('2020-01-05')
    await dlg.locator('#general-holiday-until').fill('2099-02-01') // corrected before the refusal comes back
    await page.waitForTimeout(1200)
    await expectLoc(dlg.locator('#general-note')).toBeHidden()
    await page.unroute('**/api/web/holiday')
    await ctx.close()
  })

  it('Holiday mode: a good save does not clear a newer error from another General setting', async () => {
    const { ctx, page } = await signedIn()
    await page.locator('#open-settings').click()
    const dlg = page.locator('#settings')
    let holidayPosts = 0
    await page.route('**/api/web/holiday', async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      holidayPosts++
      if (holidayPosts === 1) {
        await new Promise((r) => setTimeout(r, 300))
        return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'bad_date', message: 'Pick a date that has not passed.' }) })
      }
      await new Promise((r) => setTimeout(r, 1200)) // the second waits while the General save fails
      await route.continue()
    })
    await page.route('**/api/web/general', async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      await new Promise((r) => setTimeout(r, 600))
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'boom', message: 'Time format could not be saved.' }) })
    })
    await dlg.locator('#general-holiday-until').fill('2020-01-05')
    await dlg.locator('#general-holiday-until').fill('2099-03-01')
    await dlg.locator('#general-24h').click()
    await page.waitForTimeout(2200)
    await expectLoc(dlg.locator('#general-note')).toHaveText('Time format could not be saved.')
    await page.unroute('**/api/web/holiday')
    await page.unroute('**/api/web/general')
    await ctx.close()
  })

  it('Holiday mode: a save the box never answers gives up, says so, and the next change still saves', async () => {
    const { ctx, page } = await signedIn()
    await page.clock.install()
    await page.locator('#open-settings').click()
    const dlg = page.locator('#settings')
    let hang = true
    await page.route('**/api/web/holiday', async (route) => {
      if (route.request().method() === 'POST' && hang) {
        hang = false
        return // never answered
      }
      await route.continue()
    })
    await dlg.locator('#general-holiday').check()
    await page.clock.runFor(16_000)
    await expectLoc(dlg.locator('#general-note')).toHaveText('Your assistant did not answer, so this may not be saved.')
    const box = dlg.locator('#holiday-keep-tips')
    const was = await box.isChecked() // an earlier test may have left keep boxes ticked
    await box.click()
    await page.clock.runFor(1000) // the page's fake clock moves on, so it repaints
    await expectLoc(dlg.locator('#general-note')).toBeHidden()
    await page.unroute('**/api/web/holiday')
    await page.reload()
    await page.locator('#app').waitFor({ state: 'visible' })
    await page.locator('#open-settings').click()
    expect(await dlg.locator('#holiday-keep-tips').isChecked()).toBe(!was)
    await ctx.close()
  })

  it('General settings: first page, switches persist across reload, time zone list is real, equal times are refused', async () => {
    const { ctx, page } = await signedIn()
    await page.locator('#open-settings').click()
    const dlg = page.locator('#settings')
    const nav = dlg.locator('#settings-nav')
    await expectLoc(nav.locator('li').first()).toHaveText('General')
    await expectLoc(dlg.locator('#general-title')).toBeVisible()
    await dlg.locator('#general-24h').check()
    const help = dlg.locator('#general-autoupdate-help')
    await dlg.locator('#general-quiet').check()
    await expectLoc(help).toHaveText('Uses your quiet hours, 22:00 to 07:00.')
    await dlg.locator('#general-quiet-start').fill('23:00')
    await expectLoc(help).toHaveText('Uses your quiet hours, 23:00 to 07:00.')
    await dlg.locator('#general-quiet-end').fill('06:30')
    await expectLoc(help).toHaveText('Uses your quiet hours, 23:00 to 06:30.')
    await shot(page, '08d-settings-general')
    // Same start and end: nothing is saved, the switch stays on, and it says why.
    await dlg.locator('#general-quiet-end').fill('23:00')
    await expectLoc(dlg.locator('#general-note')).toHaveText('Pick different start and end times.')
    await expectLoc(dlg.locator('#general-quiet')).toBeChecked()
    await expectLoc(help).toHaveText('Uses your quiet hours, 23:00 to 06:30.')
    // A window under two hours saves, with the warning inline.
    await dlg.locator('#general-quiet-end').fill('00:00')
    await expectLoc(help).toHaveText('Needs quiet hours of at least 2 hours to install.')
    await expectLoc(dlg.locator('#general-note')).toBeHidden()
    await dlg.locator('#general-quiet-start').fill('22:00')
    await dlg.locator('#general-quiet-end').fill('07:00')
    await expectLoc(help).toHaveText('Uses your quiet hours, 22:00 to 07:00.')
    // Every option is a real zone; the search narrows the list.
    expect(await dlg.locator('#general-tz option').count()).toBeGreaterThan(100)
    await dlg.locator('#general-tz-search').fill('toronto')
    await expectLoc(dlg.locator('#general-tz option[value="America/Toronto"]')).toHaveCount(1)
    expect(await dlg.locator('#general-tz option').count()).toBeLessThan(10)
    await dlg.locator('#general-tz').selectOption('America/Toronto')
    await expectLoc(dlg.locator('#general-tz-search')).toHaveValue('')
    await dlg.locator('#general-autoupdate').check()
    await expectLoc(dlg.locator('#general-note')).toBeHidden()
    await page.reload()
    await page.locator('#app').waitFor({ state: 'visible' })
    await page.locator('#open-settings').click()
    await expectLoc(dlg.locator('#general-24h')).toBeChecked()
    await expectLoc(dlg.locator('#general-autoupdate')).toBeChecked()
    await expectLoc(dlg.locator('#general-quiet-start')).toHaveValue('22:00')
    await expectLoc(dlg.locator('#general-tz')).toHaveValue('America/Toronto')
    // Under 640 px the list is a row of pills with General first.
    await page.setViewportSize({ width: 600, height: 800 })
    const first = await nav.locator('li').first().boundingBox()
    const second = await nav.locator('li').nth(1).boundingBox()
    expect(second!.x).toBeGreaterThan(first!.x)
    expect(Math.abs(second!.y - first!.y)).toBeLessThan(10)
    await ctx.close()
  })

  it('settings shows what voice calls cost, as an estimate', async () => {
    const { ctx, page } = await signedIn()
    await page.locator('#open-settings').click()
    await page.locator('#settings-nav [data-page="usage"]').click()
    const usage = page.locator('#usage-section')
    await expectLoc(usage).toBeVisible()
    await expectLoc(usage.locator('#usage-today')).toContainText('1 call')
    await expectLoc(usage.locator('#usage-today')).toContainText('$0.15')
    await expectLoc(usage.locator('#usage-today')).toContainText('3 min')
    await expectLoc(usage.locator('#usage-week')).toContainText('$0.15')
    await expectLoc(usage.locator('#usage-month')).toContainText('$0.15')
    await expectLoc(usage.locator('#usage-recent li')).toHaveCount(1)
    await expectLoc(usage).toContainText(/estimate/i)
    await expectLoc(usage).not.toContainText('smoke test')
    await shot(page, '08b-settings-usage')
    await ctx.close()
  })

  it('settings exports the account as a zip download', async () => {
    const { ctx, page } = await signedIn()
    await page.locator('#open-settings').click()
    await page.locator('#settings-nav [data-page="export"]').click()
    const section = page.locator('#export-section')
    await expectLoc(section).toBeVisible()
    await expectLoc(section).toContainText(/not included/i)
    await shot(page, '08c-settings-export')
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15_000 }), page.locator('#export-download').click()])
    expect(download.suggestedFilename()).toMatch(/^havn-export-\d{4}-\d{2}-\d{2}\.zip$/)
    const path = await download.path()
    const bytes = readFileSync(path)
    expect(bytes.subarray(0, 4).toString('hex')).toBe('504b0304')
    expect(bytes.toString('latin1')).toContain('manifest.json')
    await expectLoc(section.locator('#export-status')).toContainText(/downloaded/i)
    expect(await section.locator('#export-download').isDisabled()).toBe(false)
    await ctx.close()
  })

  it('signing out from Settings returns to Sign in', async () => {
    const { ctx, page } = await signedIn()
    await page.locator('#open-settings').click()
    await page.locator('#settings-nav [data-page="devices"]').click()
    await page.locator('#dev-signout').click()
    await page.locator('#signin').waitFor({ state: 'visible' })
    await page.reload()
    await page.locator('#signin').waitFor({ state: 'visible' })
    await ctx.close()
  })

  it('creates a project from the sidebar and lists it', async () => {
    const { ctx, page } = await signedIn()
    await expectLoc(page.locator('#projects-title')).toBeVisible()
    await expectLoc(page.locator('#goals-title')).toBeVisible()
    await page.locator('#project-add').click()
    await expectLoc(page.locator('#project-dialog')).toBeVisible()
    await page.locator('#project-name').fill('Smoke Project')
    await page.locator('#project-instructions').fill('Be brief.')
    await shot(page, '09-new-project')
    await page.locator('#project-form').evaluate((f: HTMLFormElement) => f.requestSubmit())
    await expectLoc(page.locator('#project-dialog')).toBeHidden()
    await expectLoc(page.locator('#projects .project-name')).toContainText('Smoke Project')
    await ctx.close()
  })
})

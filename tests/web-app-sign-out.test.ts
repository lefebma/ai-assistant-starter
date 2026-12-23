/**
 * ADO #218, Havn iPhone app: sign out of one box and sign in to another.
 * Inside the app, Sign out asks first, tells the box when it can, and always
 * hands over to the app (which clears the phone), saying whether the box heard
 * it. A box that cannot be reached no longer keeps the app signed in.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
// @ts-expect-error plain ES module shipped to the browser, no type declarations
import * as api from '../public/app/api.js'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app')
// CRLF on a Windows checkout: patterns below are written with \n.
const js = readFileSync(join(APP, 'app.js'), 'utf-8').replace(/\r\n/g, '\n')
const html = readFileSync(join(APP, 'index.html'), 'utf-8').replace(/\r\n/g, '\n')

const APP_WINDOW = { box: 'https://box.example.com', token: 'abcDEF123_-xyz' }

function inApp(): unknown[] {
  const posted: unknown[] = []
  vi.stubGlobal('window', { __havnApp: APP_WINDOW, webkit: { messageHandlers: { havn: { postMessage: (m: unknown) => posted.push(m) } } } })
  return posted
}

function answer(status: number, type = 'application/json', body = '{}') {
  return vi.fn(async () => new Response(body, { status, headers: { 'content-type': type } }))
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  api.setSignedOutHandler(() => {})
})

describe('api.tellApp details (ADO #218)', () => {
  it('passes details along with the action', () => {
    const posted = inApp()
    api.tellApp('signOut', { told: false })
    expect(posted).toEqual([{ action: 'signOut', told: false }])
  })

  it('an action alone is sent as before', () => {
    const posted = inApp()
    api.tellApp('signedOut')
    expect(posted).toEqual([{ action: 'signedOut' }])
  })

  it('details cannot replace the action', () => {
    const posted = inApp()
    api.tellApp('signOut', { action: 'connect', told: true })
    expect(posted).toEqual([{ action: 'signOut', told: true }])
  })
})

describe('api.signOutBox (ADO #218)', () => {
  it('the box ends the session: told', async () => {
    inApp()
    const fetch = answer(200, 'application/json', '{"ok":true}')
    vi.stubGlobal('fetch', fetch)
    expect(await api.signOutBox()).toBe('told')
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://box.example.com/api/web/signout')
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer abcDEF123_-xyz')
  })

  it("the box's own 401 means already signed out: told, and the 401 handler is not run", async () => {
    inApp()
    const handler = vi.fn()
    api.setSignedOutHandler(handler)
    vi.stubGlobal('fetch', answer(401, 'application/json', '{"error":"unauthorized"}'))
    expect(await api.signOutBox()).toBe('told')
    expect(handler).not.toHaveBeenCalled()
  })

  it("a 200 that is not the box's answer is not told", async () => {
    inApp()
    vi.stubGlobal('fetch', answer(200, 'text/html', '<html>portal</html>'))
    expect(await api.signOutBox()).toBe('notTold')
    vi.stubGlobal('fetch', answer(200, 'application/json', '{}'))
    expect(await api.signOutBox()).toBe('notTold')
  })

  it("a JSON 401 that is not the box's own refusal is not told", async () => {
    inApp()
    vi.stubGlobal('fetch', answer(401, 'application/json', '{"error":"edge_login"}'))
    expect(await api.signOutBox()).toBe('notTold')
  })

  it('a 401 that is not the box (a proxy page) is not told', async () => {
    inApp()
    vi.stubGlobal('fetch', answer(401, 'text/html', '<html>login</html>'))
    expect(await api.signOutBox()).toBe('notTold')
  })

  it('a server error is not told', async () => {
    inApp()
    vi.stubGlobal('fetch', answer(502, 'text/html', 'bad gateway'))
    expect(await api.signOutBox()).toBe('notTold')
  })

  it('no connection is not told', async () => {
    inApp()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Load failed') }))
    expect(await api.signOutBox()).toBe('notTold')
  })

  it('a box that never answers is not told, within the time limit', async () => {
    inApp()
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    const started = Date.now()
    expect(await api.signOutBox({ timeout: 50 })).toBe('notTold')
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('waits at most 10 seconds by default', () => {
    const src = readFileSync(join(APP, 'api.js'), 'utf-8').replace(/\r\n/g, '\n')
    expect(src).toMatch(/export async function signOutBox\(\{ timeout = 10_000 \} = \{\}\)/)
  })
})

describe('Sign out inside the app (ADO #218)', () => {
  it('Settings > Sign out in the app goes through appSignOut, a browser signs out as before', () => {
    const handler = js.slice(js.indexOf("$('dev-signout').addEventListener"), js.indexOf('// ---------- update notice'))
    expect(handler).toMatch(/if \(api\.isAppMode\(\)\) return appSignOut\(\)/)
    expect(handler).toContain("signedOut('You are signed out.')")
  })

  it('asks first, naming the box, then tells the app whether the box heard it', () => {
    const fn = js.slice(js.indexOf('async function appSignOut()'), js.indexOf('async function appSignOut()') + 1200)
    expect(fn).toMatch(/window\.confirm\('Sign out of ' \+ host \+ '\?/)
    expect(fn).toMatch(/const result = await api\.signOutBox\(\)/)
    expect(fn).toMatch(/api\.tellApp\('signOut', \{ told: result === 'told' \}\)/)
    // Cancel changes nothing.
    expect(fn.indexOf('return')).toBeLessThan(fn.indexOf('signOutBox'))
  })

  it('a second tap while a sign-out runs does nothing', () => {
    const fn = js.slice(js.indexOf('async function appSignOut()'), js.indexOf('async function appSignOut()') + 1200)
    expect(fn).toMatch(/^async function appSignOut\(\) \{\n\s+if \(signingOut\) return/)
    expect(fn).toMatch(/signingOut = true/)
  })

  it('the Cannot reach screen offers Sign out in the app only', () => {
    expect(html).toMatch(/<button type="button" id="signin-app-signout" class="signin-app-btn" hidden>Sign out<\/button>/)
    const reach = js.slice(js.indexOf('function cannotReach()'), js.indexOf('function cannotReach()') + 400)
    expect(reach).toMatch(/if \(api\.isAppMode\(\)\) \{\n\s+show\(\$\('signin-app-connect'\), false\)\n\s+show\(\$\('signin-app-signout'\)\)/)
    const signedOutScreen = js.slice(js.indexOf('function showSignedOut('), js.indexOf('function showSignedOut(') + 700)
    expect(signedOutScreen).toContain("show($('signin-app-signout'), false)")
    expect(js).toContain("$('signin-app-signout').addEventListener('click', appSignOut)")
  })
})

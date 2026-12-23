/**
 * The page side of ADO #217: inside the Havn iPhone app the web UI comes from
 * the app bundle and calls the box across origins with a bearer token. In a
 * browser nothing changes. The box side is tests/web-app-origin.test.ts.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
// @ts-expect-error plain ES module shipped to the browser, no type declarations
import * as api from '../public/app/api.js'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app')
const js = readFileSync(join(APP, 'app.js'), 'utf-8')
const html = readFileSync(join(APP, 'index.html'), 'utf-8')

const TOKEN = 'abcDEF123_-xyz'
const BOX = 'https://box.example.com'

type Call = [string, RequestInit & { headers?: Record<string, string> }]

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function inApp(extra: Record<string, unknown> = {}, havnApp: Record<string, unknown> = { box: BOX, token: TOKEN }) {
  const postMessage = vi.fn()
  vi.stubGlobal('window', { __havnApp: havnApp, webkit: { messageHandlers: { havn: { postMessage } } }, ...extra })
  return postMessage
}

function stubFetch(answer: () => Response = () => jsonResponse({ ok: true })) {
  const fetchMock = vi.fn(async () => answer())
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
  api.setSignedOutHandler(() => {})
})

describe('app mode (ADO #217)', () => {
  it('is off in a browser: no window, no __havnApp, or no token', () => {
    expect(api.appMode()).toBeNull()
    vi.stubGlobal('window', {})
    expect(api.appMode()).toBeNull()
    // An older app build marks the box's own page but gives it no token: still same-origin.
    vi.stubGlobal('window', { __havnApp: { version: '1.0', box: BOX } })
    expect(api.appMode()).toBeNull()
    expect(api.isAppMode()).toBe(false)
  })

  it('is on with a box and a token, and keeps only the box origin', () => {
    inApp({}, { box: BOX + '/app/', token: TOKEN })
    expect(api.appMode()).toEqual({ box: BOX, token: TOKEN })
    expect(api.isAppMode()).toBe(true)
  })

  it('allows plain http only for a box on this device', () => {
    inApp({}, { box: 'http://127.0.0.1:3000', token: TOKEN })
    expect(api.appMode()).toEqual({ box: 'http://127.0.0.1:3000', token: TOKEN })
    inApp({}, { box: 'http://localhost:3000', token: TOKEN })
    expect(api.appMode()?.box).toBe('http://localhost:3000')
  })

  it.each([
    ['plain http to another machine', { box: 'http://box.example.com', token: TOKEN }],
    ['a script address', { box: 'javascript:alert(1)', token: TOKEN }],
    ['not an address', { box: 'box.example.com', token: TOKEN }],
    ['no box', { token: TOKEN }],
    ['an empty token', { box: BOX, token: '' }],
    ['a token with other characters', { box: BOX, token: 'abc\r\nX-Evil: 1' }],
    ['a token that is too long', { box: BOX, token: 'a'.repeat(129) }],
    ['a token that is not text', { box: BOX, token: 12345 }],
  ])('is off for %s', (_name, havnApp) => {
    inApp({}, havnApp)
    expect(api.appMode()).toBeNull()
  })
})

describe('apiFetch', () => {
  it('in a browser: the same-origin call it always was, with no Authorization', async () => {
    const fetchMock = stubFetch()
    await api.apiFetch('/api/web/me', { headers: { Accept: 'application/json' } })
    const [url, init] = fetchMock.mock.calls[0] as unknown as Call
    expect(url).toBe('/api/web/me')
    expect(init.credentials).toBe('same-origin')
    expect(init.headers).toEqual({ Accept: 'application/json' })
  })

  it('in the app: the box address, the bearer token, and no cookies', async () => {
    inApp()
    const fetchMock = stubFetch()
    await api.apiFetch('/api/web/me', { headers: { Accept: 'application/json' } })
    const [url, init] = fetchMock.mock.calls[0] as unknown as Call
    expect(url).toBe(BOX + '/api/web/me')
    expect(init.credentials).toBe('omit')
    expect(init.mode).toBe('cors')
    expect(init.headers).toEqual({ Accept: 'application/json', Authorization: 'Bearer ' + TOKEN })
  })

  it('in the app: a redirect is a failure, never followed (an edge page must not look like a sign-out)', async () => {
    inApp()
    const fetchMock = stubFetch()
    await api.apiFetch('/api/web/me')
    expect((fetchMock.mock.calls[0] as unknown as Call)[1].redirect).toBe('error')
  })

  it('in a browser: redirects behave as they always did', async () => {
    const fetchMock = stubFetch()
    await api.apiFetch('/api/web/me')
    expect((fetchMock.mock.calls[0] as unknown as Call)[1].redirect).toBeUndefined()
  })

  it.each(['https://evil.example/api/web/me', '//evil.example/api/web/me', '/app/index.html', 'api/web/me', ''])(
    'never sends the token anywhere but the box API (%s)',
    (path) => {
      inApp()
      const fetchMock = stubFetch()
      expect(() => api.apiFetch(path)).toThrow(TypeError)
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )
})

describe('every call goes through it', () => {
  const sse = () => new Response('event: done\ndata: {}\n\n', { headers: { 'content-type': 'text/event-stream' } })
  const calls: [string, () => Promise<unknown>, () => Response][] = [
    ['get', () => api.get('/api/web/me'), () => jsonResponse({})],
    ['post', () => api.post('/api/web/goals', { a: 1 }), () => jsonResponse({})],
    ['getFile', () => api.getFile('/api/web/export'), () => new Response('zip', { headers: { 'content-disposition': 'attachment; filename="x.zip"' } })],
    ['upload', () => api.upload(new Blob(['x'])), () => jsonResponse({ path: 'p' })],
    ['sendFile', () => api.sendFile('/api/web/projects/import', new Blob(['x'])), () => jsonResponse({})],
    ['transcribe', () => api.transcribe(new Blob(['x'], { type: 'audio/webm' })), () => jsonResponse({ text: 't' })],
    ['startVoiceCall', () => api.startVoiceCall('c1', 'sdp'), () => jsonResponse({})],
    ['endVoiceCall', () => api.endVoiceCall('s1', { wait: true }), () => jsonResponse({})],
    ['endVoiceCall keepalive', () => api.endVoiceCall('s1', { keepalive: true }), () => jsonResponse({})],
    ['voiceCallStatus', () => api.voiceCallStatus('s1'), () => jsonResponse({})],
    ['streamChat', () => api.streamChat('c1', 'hi', {}), sse],
    ['follow', () => api.follow('c1', {}), () => new Response('event: idle\ndata: {}\n\n', { headers: { 'content-type': 'text/event-stream' } })],
  ]

  it.each(calls)('%s carries the token to the box in the app', async (_name, call, answer) => {
    inApp()
    const fetchMock = stubFetch(answer)
    await call()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as Call
    expect(url.startsWith(BOX + '/api/web/')).toBe(true)
    expect(init.credentials).toBe('omit')
    expect(init.headers?.Authorization).toBe('Bearer ' + TOKEN)
  })

  it.each(calls)('%s stays same-origin in a browser', async (_name, call, answer) => {
    const fetchMock = stubFetch(answer)
    await call()
    const [url, init] = fetchMock.mock.calls[0] as unknown as Call
    expect(url.startsWith('/api/web/')).toBe(true)
    expect(init.credentials).toBe('same-origin')
    expect(init.headers?.Authorization).toBeUndefined()
  })

  it('keeps keepalive on the hang-up sent as the page closes', async () => {
    inApp()
    const fetchMock = stubFetch()
    await api.endVoiceCall('s1', { keepalive: true })
    expect((fetchMock.mock.calls[0] as unknown as Call)[1].keepalive).toBe(true)
  })

  it('reads the file name the box suggested across origins', async () => {
    inApp()
    stubFetch(() => new Response('zip', { headers: { 'content-disposition': 'attachment; filename="havn-export.zip"' } }))
    const r = await api.getFile('/api/web/export')
    expect(r.filename).toContain('havn-export.zip')
  })

  it('a 401 in the app still reaches the signed-out handler', async () => {
    inApp()
    stubFetch(() => jsonResponse({ error: 'unauthorized' }, 401))
    const handler = vi.fn()
    api.setSignedOutHandler(handler)
    await expect(api.get('/api/web/me')).rejects.toMatchObject({ status: 401 })
    expect(handler).toHaveBeenCalledTimes(1)
  })
})

describe('telling the app', () => {
  it('posts the action to the app in app mode', () => {
    const postMessage = inApp()
    api.tellApp('signedOut')
    expect(postMessage).toHaveBeenCalledWith({ action: 'signedOut' })
  })

  it('does nothing in a browser, even one that has a havn handler', () => {
    const postMessage = vi.fn()
    vi.stubGlobal('window', { webkit: { messageHandlers: { havn: { postMessage } } } })
    api.tellApp('signedOut')
    expect(postMessage).not.toHaveBeenCalled()
  })

  it('does not throw when the handler is missing', () => {
    vi.stubGlobal('window', { __havnApp: { box: BOX, token: TOKEN } })
    expect(() => api.tellApp('signedOut')).not.toThrow()
  })
})

describe('the page in app mode (app.js)', () => {
  it('calls the box only through api.js', () => {
    expect(js).not.toMatch(/[^.\w]fetch\(/)
  })

  it('tells the app when the box signs it out, but not when the box is unreachable', () => {
    const signedOut = js.slice(js.indexOf('let appToldSignedOut'), js.indexOf('function cannotReach('))
    expect(signedOut).toContain("api.tellApp('signedOut')")
    // Once per page, however many calls come back 401 together.
    expect(signedOut).toContain('if (!appToldSignedOut)')
    // Only cannotReach itself: Sign out on that screen (appSignOut, ADO #218) follows it.
    const cannotReach = js.slice(js.indexOf('function cannotReach('), js.indexOf('// Sign out inside the iPhone app (ADO #218)'))
    expect(cannotReach).not.toContain('tellApp')
    expect(js).toContain("api.setSignedOutHandler(() => signedOut(''))")
    // Settings > Sign out, and the preview's own 401 checks.
    expect(js).toContain("signedOut('You are signed out.')")
    expect(js).not.toContain("res.status === 401) return showSignedOut")
  })

  it('never trades a link from the address in app mode', () => {
    expect(js).toContain('api.isAppMode() ? null : hash.match(')
    expect(js).toContain("!api.isAppMode() && /(?:^#|&)token=/.test(location.hash)")
  })

  it('offers Try again when the box cannot be reached', () => {
    expect(html).toContain('id="signin-retry"')
  })

  it('fetches pictures, PDFs and downloads from the box with the token, never as raw addresses', () => {
    expect(js).toContain("plan.mode === 'media' || (plan.mode === 'embed' && api.isAppMode())")
    // The picture keeps the preview's type check, so it can only be one of the allowed image types.
    const load = js.slice(js.indexOf('async function loadBoxImage('), js.indexOf('async function loadBoxImage(') + 700)
    expect(load).toContain("previewBlobType('image'")
    // Downloads are saved as plain bytes, never opened as what the box said they were.
    const save = js.slice(js.indexOf('async function saveFromBox('), js.indexOf('async function saveFromBox(') + 500)
    expect(save).toContain("type: 'application/octet-stream'")
    // Settings > Export too: the zip is saved as plain bytes, never as the type the box sent.
    const exp = js.slice(js.indexOf("api.getFile('/api/web/export')"), js.indexOf("api.getFile('/api/web/export')") + 400)
    expect(exp).toContain("new Blob([blob], { type: 'application/octet-stream' })")
  })
})

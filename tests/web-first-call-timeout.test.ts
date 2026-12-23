/**
 * ADO #220: a box that takes the connection but never answers. The page's
 * first call (/api/web/me) has a time limit, so the app and the browser show
 * "Cannot reach" with Try again instead of the logo for a minute or more.
 * Every other call keeps no limit: replies, voice and uploads can take long.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
// @ts-expect-error plain ES module shipped to the browser, no type declarations
import * as api from '../public/app/api.js'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app')
const js = readFileSync(join(APP, 'app.js'), 'utf-8')

type Init = RequestInit & { signal?: AbortSignal }

/** A fetch that never answers until its signal aborts, as a frozen box would. */
function hangingFetch() {
  const fetchMock = vi.fn(
    (_url: string, init: Init = {}) =>
      new Promise<Response>((_res, rej) => {
        init.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))
      }),
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** Headers arrive, then the body never finishes until the signal aborts. */
function stalledBodyFetch() {
  const fetchMock = vi.fn(async (_url: string, init: Init = {}) => {
    const body = new ReadableStream({
      start(ctl) {
        ctl.enqueue(new TextEncoder().encode('{"assistantName":'))
        init.signal?.addEventListener('abort', () => ctl.error(new DOMException('aborted', 'AbortError')))
      },
    })
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  api.setSignedOutHandler(() => {})
})

describe('api.get with a time limit (ADO #220)', () => {
  it('gives up after the limit with a network-style error, and stops the request', async () => {
    vi.useFakeTimers()
    const fetchMock = hangingFetch()
    const p = api.get('/api/web/me', { timeout: 12_000 })
    const caught = p.catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(11_999)
    expect(fetchMock.mock.calls[0]![1]!.signal!.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    const err = await caught
    // A TypeError is what the page already reads as "cannot reach".
    expect(err).toBeInstanceOf(TypeError)
    expect(fetchMock.mock.calls[0]![1]!.signal!.aborted).toBe(true)
  })

  it('also gives up when the answer starts but never finishes', async () => {
    vi.useFakeTimers()
    stalledBodyFetch()
    const caught = api.get('/api/web/me', { timeout: 12_000 }).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(12_000)
    // Never a half-read null that the page would take as a signed-in answer.
    expect(await caught).toBeInstanceOf(TypeError)
  })

  it('a quick answer is returned and the timer is cleared', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"assistantName":"Nami"}', { headers: { 'content-type': 'application/json' } })))
    await expect(api.get('/api/web/me', { timeout: 12_000 })).resolves.toEqual({ assistantName: 'Nami' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a 401 inside the limit is still a sign-out, not a timeout', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"unauthorized"}', { status: 401, headers: { 'content-type': 'application/json' } })))
    const handler = vi.fn()
    api.setSignedOutHandler(handler)
    await expect(api.get('/api/web/me', { timeout: 12_000 })).rejects.toMatchObject({ status: 401 })
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('without a limit nothing changes: no signal, no timer', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn(async (_u: string, _i: Init) => new Response('{}', { headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    await api.get('/api/web/projects')
    expect(fetchMock.mock.calls[0]![1].signal).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('holds even when the engine ignores the abort entirely (no reliance on WebKit stopping the read)', async () => {
    vi.useFakeTimers()
    // A fetch that never settles and never looks at its signal.
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    const caught = api.get('/api/web/me', { timeout: 12_000 }).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(12_000)
    expect(await caught).toBeInstanceOf(TypeError)
  })

  it('holds when the body stalls and the abort does not stop it', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{')) } }), { headers: { 'content-type': 'application/json' } })),
    )
    const caught = api.get('/api/web/me', { timeout: 12_000 }).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(12_000)
    expect(await caught).toBeInstanceOf(TypeError)
  })

  it('the link exchange has the same limit when asked, and none otherwise', async () => {
    vi.useFakeTimers()
    const fetchMock = hangingFetch()
    const caught = api.exchange('link-token', { timeout: 12_000 }).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(12_000)
    expect(await caught).toBeInstanceOf(TypeError)
    expect(fetchMock.mock.calls[0]![1]!.signal!.aborted).toBe(true)
    vi.stubGlobal('fetch', vi.fn(async (_u: string, i: Init) => new Response(null, { status: i.signal ? 500 : 200 })))
    await expect(api.exchange('link-token')).resolves.toBe(true)
  })

  it('works the same in the app: the limit and the bearer token together', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', { __havnApp: { box: 'https://box.example.com', token: 'abcDEF123_-xyz' } })
    const fetchMock = hangingFetch()
    const caught = api.get('/api/web/me', { timeout: 12_000 }).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(12_000)
    expect(await caught).toBeInstanceOf(TypeError)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://box.example.com/api/web/me')
    expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer abcDEF123_-xyz')
  })
})

describe('the page (ADO #220)', () => {
  it('limits only the first call: every /api/web/me in boot() has the time limit', () => {
    const boot = js.slice(js.indexOf('async function boot()'), js.indexOf('async function start()'))
    const calls = boot.match(/api\.get\('\/api\/web\/me'[^)]*\)/g) ?? []
    expect(calls.length).toBe(2)
    for (const c of calls) expect(c).toContain('{ timeout: FIRST_CALL_MS }')
    expect(js).toMatch(/const FIRST_CALL_MS = (\d+)_?(\d*)/)
    const ms = Number(js.match(/const FIRST_CALL_MS = ([\d_]+)/)![1]!.replace(/_/g, ''))
    // The screen shows within 15 seconds of the call starting.
    expect(ms).toBeGreaterThanOrEqual(8_000)
    expect(ms).toBeLessThanOrEqual(13_000)
  })

  it('the link exchange in boot() has the limit too, and nothing else does (replies, voice, uploads can be slow)', () => {
    const boot = js.slice(js.indexOf('async function boot()'), js.indexOf('async function start()'))
    expect(boot).toContain('api.exchange(token, { timeout: FIRST_CALL_MS })')
    expect(js.match(/timeout: FIRST_CALL_MS/g)?.length).toBe(3)
  })

  it('a boot() that a newer one replaced shows nothing when it finally gives up', () => {
    const boot = js.slice(js.indexOf('async function boot()'), js.indexOf('async function start()'))
    expect(boot).toContain('const run = ++bootRun')
    // Every place that shows a screen or starts the app is behind a staleness check.
    const shows = boot.split('\n').filter((l) => /cannotReach\(\)|showSignedOut\(|start\(\)/.test(l)).length
    const checks = (boot.match(/if \(stale\(\)\) return/g) ?? []).length
    expect(checks).toBeGreaterThanOrEqual(5)
    expect(shows).toBeGreaterThan(0)
  })

  it('a link that cannot reach the box says Cannot reach, not that the link expired', () => {
    const boot = js.slice(js.indexOf('async function boot()'), js.indexOf('async function start()'))
    expect(boot).toContain('if (err instanceof TypeError) {')
  })

  it('an answer that is not an account is not taken as signed in', () => {
    const boot = js.slice(js.indexOf('async function boot()'), js.indexOf('async function start()'))
    expect(boot).toContain("if (!me || typeof me !== 'object' || Array.isArray(me)) return cannotReach()")
  })

  it('offers Try again in a browser too, not only in the app', () => {
    const cannotReach = js.slice(js.indexOf('function cannotReach('), js.indexOf('api.setSignedOutHandler'))
    expect(cannotReach).toMatch(/\n  show\(\$\('signin-retry'\)\)/)
  })

  it('Try again after a link that could not reach the box tries that link again (v1.109.2)', () => {
    const boot = js.slice(js.indexOf('async function boot()'), js.indexOf('async function start()'))
    expect(js).toContain('let retryToken = null')
    expect(boot).toContain('const token = m ? decodeURIComponent(m[1]) : api.isAppMode() ? null : retryToken')
    expect(boot.match(/retryToken = token/g)?.length).toBe(2)
  })

  it('a link sent while the box is down (a proxy answers 502) says Cannot reach, not expired (v1.109.2)', () => {
    const boot = js.slice(js.indexOf('async function boot()'), js.indexOf('async function start()'))
    expect(boot).toContain('if (err instanceof TypeError || err.status !== 401)')
  })

  it('a replaced boot() never writes the account: it is set only after the staleness check (v1.109.2)', () => {
    const boot = js.slice(js.indexOf('async function boot()'), js.indexOf('async function start()'))
    expect(boot).not.toMatch(/state\.me = await api\.get|state\.me = state\.me \|\| \(await/)
  })
})

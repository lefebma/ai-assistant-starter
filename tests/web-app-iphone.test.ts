/**
 * ADO #213, #214 and #215, Havn iPhone app.
 * #213: the app opens without the keyboard covering half the screen.
 * #214: while a voice call is on (connecting, live or ending) the app keeps the
 * screen on; as soon as it is over, however it ends, normal sleep comes back.
 * #215: a microphone the app is not allowed to use says where to turn it on
 * (the device's Settings, not a browser's site settings). The wording avoids a
 * Settings path, which moved under Apps in iOS 18 (the app supports iOS 16).
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
// @ts-expect-error plain ES module shipped to the browser, no type declarations
import * as api from '../public/app/api.js'
// @ts-expect-error plain ES module shipped to the browser, no type declarations
import { micProblem } from '../public/app/dictation.js'
// @ts-expect-error plain ES module shipped to the browser, no type declarations
import { callProblem } from '../public/app/voicecall.js'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app')
// CRLF on a Windows checkout: patterns below are written with \n.
const js = readFileSync(join(APP, 'app.js'), 'utf-8').replace(/\r\n/g, '\n')

const APP_WINDOW = { box: 'https://box.example.com', token: 'abcDEF123_-xyz' }

function inApp(plugin: Record<string, unknown> | null) {
  vi.stubGlobal('window', { __havnApp: APP_WINDOW, Capacitor: plugin ? { Plugins: { KeepAwake: plugin } } : undefined })
}

function fakePlugin() {
  return { keepAwake: vi.fn(async () => {}), allowSleep: vi.fn(async () => {}) }
}

afterEach(() => {
  vi.unstubAllGlobals()
  api.resetKeepAwakeForTest()
})

describe('api.keepAwake (ADO #214)', () => {
  it('in the app, on asks the native plugin to keep the screen on and off lets it sleep', () => {
    const p = fakePlugin()
    inApp(p)
    api.keepAwake(true)
    expect(p.keepAwake).toHaveBeenCalledTimes(1)
    api.keepAwake(false)
    expect(p.allowSleep).toHaveBeenCalledTimes(1)
  })

  it('only tells the plugin when the wish changes', () => {
    const p = fakePlugin()
    inApp(p)
    api.keepAwake(true)
    api.keepAwake(true)
    api.keepAwake(true)
    expect(p.keepAwake).toHaveBeenCalledTimes(1)
    api.keepAwake(false)
    api.keepAwake(false)
    expect(p.allowSleep).toHaveBeenCalledTimes(1)
  })

  it('the first call always goes through, so a page that loads after a stuck call lets the screen sleep', () => {
    const p = fakePlugin()
    inApp(p)
    api.keepAwake(false)
    expect(p.allowSleep).toHaveBeenCalledTimes(1)
  })

  it('does nothing in a browser', () => {
    const p = fakePlugin()
    vi.stubGlobal('window', { Capacitor: { Plugins: { KeepAwake: p } } })
    api.keepAwake(true)
    expect(p.keepAwake).not.toHaveBeenCalled()
  })

  it('an app without the plugin, or a plugin that fails, never breaks the call', async () => {
    inApp(null)
    expect(() => api.keepAwake(true)).not.toThrow()
    api.resetKeepAwakeForTest()
    const failing = { keepAwake: vi.fn(async () => { throw new Error('nope') }), allowSleep: vi.fn(() => { throw new Error('sync nope') }) }
    inApp(failing)
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    expect(() => api.keepAwake(true)).not.toThrow()
    expect(() => api.keepAwake(false)).not.toThrow()
    await new Promise((r) => setTimeout(r, 10))
    process.off('unhandledRejection', unhandled)
    expect(unhandled).not.toHaveBeenCalled()
  })
})

describe('the page keeps the screen on only while a call is on (ADO #214)', () => {
  const paint = js.slice(js.indexOf('function paintCall()'), js.indexOf('/** The live captions'))

  it('paintCall, which runs on every call change and when a call is cleared, keeps it on only while connecting or live', () => {
    // Not while ending: the microphone is already let go, and the hang-up
    // request can wait a minute on a half-open network.
    expect(paint).toContain("api.keepAwake(phase === 'connecting' || phase === 'live')")
  })

  it('every way a call ends goes through clearCall, which repaints', () => {
    const clear = js.slice(js.indexOf('function clearCall()'), js.indexOf('function callEnded('))
    expect(clear).toContain('vc.call = null')
    expect(clear).toContain('paintCall()')
    const leave = js.slice(js.indexOf('function leaveCall()'), js.indexOf("$('call').addEventListener"))
    expect(leave).toContain('clearCall()')
    const ended = js.slice(js.indexOf('function callEnded('), js.indexOf('/** The box filed'))
    expect(ended).toContain('clearCall()')
    const start = js.slice(js.indexOf('async function startCall()'), js.indexOf('function clearCall()'))
    expect(start).toContain('clearCall()') // a call that never connected
  })

  it('a page that loads lets the screen sleep straight away, before any sign-in', () => {
    expect(js).toMatch(/\napi\.keepAwake\(false\)/)
    expect(js.indexOf('\napi.keepAwake(false)')).toBeLessThan(js.indexOf('async function boot()'))
  })

  it('a page going away lets the screen sleep even with no call on it', () => {
    expect(js).toContain("window.addEventListener('pagehide', () => api.keepAwake(false))")
  })
})

describe('a blocked microphone says where to turn it on (ADO #215)', () => {
  const denied = Object.assign(new Error('denied'), { name: 'NotAllowedError' })

  it('in the app: dictation points to the Settings app, Havn, Microphone', () => {
    const msg = micProblem(denied, { app: true })
    expect(msg).toContain('Open the Settings app, find Havn and turn on Microphone')
    expect(msg).not.toMatch(/browser/i)
    expect(msg).toContain('tap the microphone again')
  })

  it('in the app: a voice call points there too', () => {
    const msg = callProblem(denied, { app: true })
    expect(msg).toContain('Open the Settings app, find Havn and turn on Microphone')
    expect(msg).not.toMatch(/browser/i)
    expect(msg).toContain('voice chat button again')
  })

  it('in the app: speech recognition refused (dictation on a box without transcription) names both switches', () => {
    for (const code of ['not-allowed', 'service-not-allowed']) {
      const msg = micProblem({ error: code }, { app: true })
      expect(msg).toContain('turn on Microphone and Speech Recognition')
      expect(msg).not.toMatch(/browser/i)
    }
  })

  it("in a browser nothing changes: it points to the browser's site settings", () => {
    expect(micProblem(denied)).toContain("browser's settings for this site")
    expect(callProblem(denied)).toContain("browser's settings for this site")
    expect(micProblem({ name: 'not-allowed' })).toContain("browser's settings for this site")
  })

  it('other problems read the same in the app', () => {
    const busy = { name: 'NotReadableError' }
    expect(micProblem(busy, { app: true })).toBe(micProblem(busy))
    expect(callProblem(busy, { app: true })).toBe(callProblem(busy))
  })

  it('the page tells both which one it is', () => {
    expect(js.match(/micProblem\(err, \{ app: api\.isAppMode\(\) \}\)/g)?.length).toBe(2)
    expect(js.match(/callProblem\(err, \{ app: api\.isAppMode\(\) \}\)/g)?.length).toBe(1)
  })
})

describe('the app opens without the keyboard (ADO #213)', () => {
  const start = js.slice(js.indexOf('async function start()'), js.indexOf('// ---------- drawers and files panel'))

  it('start() leaves the chat box unfocused inside the app on a touch screen, so no keyboard pops up and hides the header', () => {
    expect(start).toContain("if (!(api.isAppMode() && matchMedia('(pointer: coarse)').matches)) $('input').focus()")
    expect(start).not.toMatch(/\n  \$\('input'\)\.focus\(\)/)
  })
})

describe('a voice call shows Connecting while it connects (found with ADO #214)', () => {
  const sc = js.slice(js.indexOf('async function startCall()'), js.indexOf('function clearCall()'))

  it('startCall paints after start() has set the phase, not before', () => {
    // start() sets phase "connecting" before its first await; painting before
    // calling it left the button and the screen as if no call had begun.
    expect(sc).toMatch(/const starting = call\.start\(\)\n  paintCall\(\)\n  try \{\n    await starting/)
    expect(sc).not.toMatch(/vc\.call = call\n  paintCall\(\)/)
  })
})

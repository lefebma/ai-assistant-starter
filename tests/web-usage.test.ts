/**
 * Card #290: Settings > Usage. What voice calls cost, from the transcripts the
 * calls already leave behind (seconds billed), priced by one rate. Read only,
 * main chat only, no transcript text in the answer.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { startOnFreePort } from './helpers/free-port.js'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const h = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  const store = mkdtempSync(join(tmpdir(), 'web-usage-store-'))
  process.env['AGENT_STORE_DIR'] = store
  return { store }
})

vi.mock('../src/config.js', async (orig) => ({
  ...(await orig<typeof import('../src/config.js')>()),
  PRIMARY_CHAT_ID: '4242',
}))

import { buildUsage } from '../src/web/usage.js'

// Noon in Toronto on Monday 2026-12-07.
const NOW = Date.parse('2026-12-07T17:00:00Z')
const TZ = 'America/Toronto'

const call = (id: string, startedAt: string, seconds: number | null) => ({ id, startedAt: Date.parse(startedAt), seconds })

describe('buildUsage windows', () => {
  const calls = [
    call('a', '2026-12-07T13:00:00Z', 120), // today 08:00
    call('b', '2026-12-04T15:00:00Z', 300), // three days ago
    call('c', '2026-12-01T05:30:00Z', 60), // Dec 1 00:30 local: oldest day of the 7, first of the month
    call('d', '2026-12-01T04:30:00Z', 600), // Nov 30 23:30 local: UTC says December, the install says November
    call('e', '2026-11-20T15:00:00Z', 60), // last month
  ]
  const u = buildUsage(calls, { now: NOW, timeZone: TZ, usdPerMinute: 0.3 })

  it('counts today in the install timezone', () => {
    expect(u.today).toEqual({ calls: 1, seconds: 120, costUsd: 0.6 })
  })
  it('counts seven calendar days ending today, not UTC days', () => {
    expect(u.last7Days).toEqual({ calls: 3, seconds: 480, costUsd: 2.4 })
  })
  it('counts the install month, not the UTC month', () => {
    expect(u.month).toEqual({ calls: 3, seconds: 480, costUsd: 2.4 })
  })
  it('lists recent calls newest first with id, time, seconds and cost only', () => {
    expect(u.recent.map((r) => r.id)).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(Object.keys(u.recent[0]!).sort()).toEqual(['costUsd', 'id', 'seconds', 'startedAt'])
    expect(u.recent[0]!.costUsd).toBe(0.6)
  })
  it('caps the recent list', () => {
    const many = Array.from({ length: 40 }, (_, i) => call('x' + i, '2026-12-05T15:00:00Z', 60))
    expect(buildUsage(many, { now: NOW, timeZone: TZ, usdPerMinute: 0.3 }).recent.length).toBe(20)
  })
  it('counts a call with unknown length but prices nothing for it', () => {
    const r = buildUsage([call('n', '2026-12-07T13:00:00Z', null)], { now: NOW, timeZone: TZ, usdPerMinute: 0.3 })
    expect(r.today).toEqual({ calls: 1, seconds: 0, costUsd: 0 })
    expect(r.recent[0]!.costUsd).toBeNull()
  })
  it('is empty with no calls', () => {
    const r = buildUsage([], { now: NOW, timeZone: TZ, usdPerMinute: 0.3 })
    expect(r.today).toEqual({ calls: 0, seconds: 0, costUsd: 0 })
    expect(r.recent).toEqual([])
  })
  it('shows no cost when there is no rate', () => {
    const r = buildUsage(calls, { now: NOW, timeZone: TZ, usdPerMinute: 0 })
    expect(r.today.costUsd).toBeNull()
    expect(r.recent[0]!.costUsd).toBeNull()
    expect(r.today.calls).toBe(1)
  })
})

describe('buildUsage with standby (ADO #207)', () => {
  it('prices paused seconds at the standby rate and the rest at the active rate', () => {
    const u = buildUsage(
      [{ id: 'p', startedAt: NOW - 60_000, seconds: 900, pausedSeconds: 300 }],
      { now: NOW, timeZone: TZ, usdPerMinute: 0.05, standbyUsdPerMinute: 0.02 },
    )
    // 600 s x $0.05/min + 300 s x $0.02/min = $0.50 + $0.10
    expect(u.today.costUsd).toBeCloseTo(0.6, 6)
    expect(u.recent[0]!.costUsd).toBeCloseTo(0.6, 6)
    expect(u.today.seconds).toBe(900)
  })

  it('never counts more paused time than the call lasted', () => {
    const u = buildUsage([{ id: 'p', startedAt: NOW - 60_000, seconds: 120, pausedSeconds: 500 }], { now: NOW, timeZone: TZ, usdPerMinute: 0.05, standbyUsdPerMinute: 0.02 })
    expect(u.today.costUsd).toBeCloseTo(0.04, 6) // all 120 s at $0.02/min
  })

  it('prices everything at the active rate when no standby rate is given or nothing was paused', () => {
    const calls = [{ id: 'p', startedAt: NOW - 60_000, seconds: 900, pausedSeconds: 300 }]
    expect(buildUsage(calls, { now: NOW, timeZone: TZ, usdPerMinute: 0.05 }).today.costUsd).toBeCloseTo(0.75, 6)
    const none = [{ id: 'q', startedAt: NOW - 60_000, seconds: 120 }]
    expect(buildUsage(none, { now: NOW, timeZone: TZ, usdPerMinute: 0.05, standbyUsdPerMinute: 0.02 }).today.costUsd).toBeCloseTo(0.1, 6)
  })
})

describe('buildUsage with a bad timezone', () => {
  it('falls back to UTC instead of throwing', () => {
    expect(() => buildUsage([], { now: NOW, timeZone: 'Not/AZone', usdPerMinute: 0.05 })).not.toThrow()
  })
})

describe('GET /api/web/usage', () => {
  let port = 0
  let server: typeof import('../src/http-server.js')
  const cookies: Record<string, string> = {}

  function transcript(chat: string, name: string, started: string, seconds: number): void {
    const dir = join(h.store, 'voice-transcripts', chat)
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, name + '.md'),
      `# Voice call\n\n- Started: ${started}\n- Seconds: ${seconds}\n- 0 backend lookups\n- Session: s\n\n**User:** my secret plan is purple\n\n**Assistant:** noted\n`,
    )
  }

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    const env = await import('../src/env.js')
    env.setTimezoneOverride(TZ)
    const db = await import('../src/db.js')
    db.initDatabase()
    db.addAuthorizedChat('777', 'second person', '4242')
    db.setAuthorizedChatLevel('777', 'full')
    const sessions = await import('../src/web/sessions.js')
    server = await import('../src/http-server.js')
    port = await startOnFreePort(server)
    for (const chat of ['4242', '777']) {
      const { token } = sessions.mintWebLink(chat)
      cookies[chat] = `havn_web=${sessions.exchangeWebLink(token, 'test')!.sessionId}`
    }
    transcript('4242', '2026-12-07-08-00-aaaaaa', '2026-12-07T13:00:00Z', 120)
    transcript('4242', '2026-12-04-10-00-bbbbbb', '2026-12-04T15:00:00Z', 300)
    transcript('777', '2026-12-07-08-30-cccccc', '2026-12-07T13:30:00Z', 900)
  })
  afterAll(async () => {
    vi.useRealTimers()
    ;(await import('../src/env.js')).setTimezoneOverride(null)
    await server.stopHttpServer()
  })

  const get = (cookie?: string) =>
    fetch(`http://127.0.0.1:${port}/api/web/usage`, { headers: cookie ? { Cookie: cookie } : {} })

  it('refuses a request without a session', async () => {
    expect((await get()).status).toBe(401)
  })

  it('skips an unreadable transcript entry instead of failing the whole panel', async () => {
    mkdirSync(join(h.store, 'voice-transcripts', '4242', 'broken.md'), { recursive: true })
    const r = await get(cookies['4242'])
    expect(r.status).toBe(200)
    const body = (await r.json()) as { meters: Array<Record<string, any>> }
    expect(body.meters[0].recent.length).toBeGreaterThan(0)
  })

  it('gives the main chat its totals in dollars, flagged as an estimate', async () => {
    const r = await get(cookies['4242'])
    expect(r.status).toBe(200)
    const body = (await r.json()) as { currency: string; estimate: boolean; meters: Array<Record<string, any>> }
    expect(body.currency).toBe('USD')
    expect(body.estimate).toBe(true)
    const voice = body.meters.find((m) => m.id === 'voice')!
    expect(voice.today).toEqual({ calls: 1, seconds: 120, costUsd: 0.1 })
    expect(voice.last7Days).toEqual({ calls: 2, seconds: 420, costUsd: 0.35 })
    expect(voice.month).toEqual({ calls: 2, seconds: 420, costUsd: 0.35 })
    expect(voice.recent).toHaveLength(2)
  })

  it('never carries what was said', async () => {
    const text = await (await get(cookies['4242'])).text()
    expect(text).not.toContain('purple')
    expect(text).not.toContain('noted')
  })

  it('answers any other chat with not_found', async () => {
    const r = await get(cookies['777'])
    expect(r.status).toBe(404)
    expect(((await r.json()) as { error: string }).error).toBe('not_found')
  })

  it('does not accept writes', async () => {
    const r = await fetch(`http://127.0.0.1:${port}/api/web/usage`, {
      method: 'POST',
      headers: { Cookie: cookies['4242']!, 'X-Havn-Web': '1', 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(r.status).toBeGreaterThanOrEqual(400)
  })
})

describe('the page wording', () => {
  it('formats totals, small amounts and unknowns', async () => {
    const u = await import('../public/app/usage.js')
    expect(u.totalLine({ calls: 1, seconds: 180, costUsd: 0.15 })).toBe('1 call, 3 min, $0.15')
    expect(u.totalLine({ calls: 2, seconds: 0, costUsd: null })).toBe('2 calls, 0 min')
    expect(u.formatMoney(0.004)).toBe('$0.004')
    expect(u.formatMoney(null)).toBe('')
    expect(u.voiceMeter({ meters: [{ id: 'voice' }] })).toEqual({ id: 'voice' })
    expect(u.voiceMeter(null)).toBeNull()
  })
})

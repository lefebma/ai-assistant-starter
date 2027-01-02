/**
 * Card #266: the maps proxy Worker and the box's maps client. The real Worker
 * code runs against an in-memory stand-in for Durable Objects and a fake
 * Google; the box's client talks to it through a fetch that calls the Worker
 * directly.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import worker, { BoxMaps, CACHE_TTL_MS, losAngelesDay, type Env } from '../deploy/maps-proxy/worker.js'
import { sha256Hex } from '../src/assurance/witness-protocol.js'
import { createMapsClient, MAPS_TIMEOUT_MS, TRAVEL_TIME_UNAVAILABLE } from '../src/maps/client.js'
import { GOOGLE_ATTRIBUTION } from '../src/maps/google.js'
import { USD_PER_1000, microUsdFor } from '../src/maps/pricing.js'
import { recordMapsSpend, readAiUsage, AI_USAGE_FILE } from '../src/ai-usage.js'
import { MANAGED_AI_FILE } from '../src/ai-limit.js'
import { logger } from '../src/logger.js'
import { connectBox, connectScript, lockedEnvScript } from '../scripts/hosted/maps-token.js'
import { LAYOUT_PROBE } from '../scripts/hosted/box-ssh.js'
import { ROOT_TOOL } from '../src/deploy/setup-edge.js'
import { spawnSync } from 'node:child_process'
import { CAN_RUN_BOX_SCRIPTS, fakeBox } from './box-script-fixture.js'

const ADMIN = 'admin-secret-token'
const HOME = '12 Private Lane, Oakville ON'
const OFFICE = '100 King St W, Toronto'
const CAFE = 'Starbucks King and Bay'

type Google = { calls: string[]; bodies: string[]; mode: 'ok' | 'down' | 'hang' | 'empty' }

function fakeGoogle(g: Google): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    g.calls.push(url)
    g.bodies.push(String(init?.body ?? ''))
    if (g.mode === 'hang') {
      return new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' }))))
    }

    if (g.mode === 'down') return new Response('{"error":{"message":"backend"}}', { status: 503 })
    if (url.includes('geocode')) {
      return Response.json(g.mode === 'empty' ? { status: 'ZERO_RESULTS', results: [] } : { status: 'OK', results: [{ formatted_address: OFFICE, geometry: { location: { lat: 43.65, lng: -79.38 } } }] })
    }
    if (url.includes('computeRoutes')) return Response.json({ routes: [{ duration: '1520s', staticDuration: '1200s', distanceMeters: 31000 }] })
    return Response.json({ places: [{ id: 'p1', displayName: { text: 'Starbucks' }, formattedAddress: '199 Bay St', location: { latitude: 43.648, longitude: -79.379 } }] })
  }) as typeof fetch
}

function makeEnv(g: Google): Env & { clock: { now: number }; dailyFaults: { get: boolean; put: boolean } } {
  const instances = new Map<string, BoxMaps>()
  const clock = { now: Date.parse('2026-11-10T15:00:00Z') }
  const dailyFaults = { get: false, put: false }
  const env = {
    clock,
    dailyFaults,
    ADMIN_TOKEN_SHA256: '',
    GOOGLE_MAPS_API_KEY: 'google-key-on-the-worker',
    DEFAULT_MONTHLY_REQUESTS: '1000',
    BOX_GEOCODING_DAILY_LIMIT: '1000',
    BOX_ROUTES_DAILY_LIMIT: '1000',
    BOX_PLACES_DAILY_LIMIT: '1000',
    GOOGLE_FETCH: fakeGoogle(g),
    MAPS: {
      idFromName: (name: string) => name,
      get(id: unknown) {
        const name = id as string
        let inst = instances.get(name)
        if (!inst) {
          const store = new Map<string, unknown>()
          let gate: Promise<void> = Promise.resolve()
          inst = new BoxMaps({
            storage: {
              get: async (k: string) => {
                if (name === '__daily' && dailyFaults.get && k.startsWith('daily:')) throw new Error('daily read failed')
                return structuredClone(store.get(k)) as never
              },
              put: async (k: string, v: unknown) => {
                if (name === '__daily' && dailyFaults.put && k.startsWith('daily:')) throw new Error('daily write failed')
                store.set(k, structuredClone(v))
              },
              delete: async (k: string) => store.delete(k),
              list: async ({ prefix }: { prefix: string }) => new Map([...store].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)])) as never,
            },
            blockConcurrencyWhile: (fn) => {
              const result = gate.then(fn, fn)
              gate = result.then(() => undefined, () => undefined)
              return result
            },
          }, env as unknown as Env)
          inst.now = () => clock.now
          instances.set(name, inst)
        }
        return inst
      },
    },
  }
  return env as unknown as Env & { clock: { now: number }; dailyFaults: { get: boolean; put: boolean } }
}

const call = (env: Env, path: string, token: string | null, init: RequestInit = {}) =>
  worker.fetch(new Request(`https://maps.test${path}`, { ...init, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json', ...(init.headers ?? {}) } }), env)

const post = (env: Env, path: string, token: string | null, body: unknown) => call(env, path, token, { method: 'POST', body: JSON.stringify(body) })

async function issue(env: Env, box: string): Promise<string> {
  const r = await post(env, `/v1/admin/boxes/${box}/token`, ADMIN, {})
  expect(r.status).toBe(200)
  return ((await r.json()) as { token: string }).token
}

const dailyUsage = async (env: Env, day?: string) => {
  const path = `/v1/admin/daily-usage${day ? `?day=${day}` : ''}`
  return (await (await call(env, path, ADMIN)).json()) as {
    day: string
    calls: Record<string, { requests: number; limit: number; boxLimit: number; boxes: Record<string, number>; events: Array<{ id: string; threshold: number }> }>
  }
}

const viaWorker = (env: Env) => ((u: string, init: RequestInit) => worker.fetch(new Request(u, init), env)) as typeof fetch

let g: Google, env: Env & { clock: { now: number }; dailyFaults: { get: boolean; put: boolean } }, logs: string[], spend: number[]
beforeEach(async () => {
  g = { calls: [], bodies: [], mode: 'ok' }
  env = makeEnv(g)
  env.ADMIN_TOKEN_SHA256 = await sha256Hex(ADMIN)
  logs = []
  spend = []
  const capture = (...args: unknown[]) => void logs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '))
  vi.spyOn(console, 'log').mockImplementation(capture)
  vi.spyOn(console, 'warn').mockImplementation(capture)
  vi.spyOn(console, 'error').mockImplementation(capture)
  for (const level of ['info', 'warn', 'error', 'debug'] as const) vi.spyOn(logger, level).mockImplementation(((...a: unknown[]) => capture(...a)) as never)
})
afterEach(() => vi.restoreAllMocks())

describe('maps proxy Worker: tokens', () => {
  it('refuses a missing token, an unknown one and another box\'s secret', async () => {
    const a = await issue(env, 'box-a')
    await issue(env, 'box-b')
    expect((await post(env, '/v1/geocode', null, { text: OFFICE })).status).toBe(401)
    expect((await post(env, '/v1/geocode', 'box-a.wrong', { text: OFFICE })).status).toBe(401)
    expect((await post(env, '/v1/geocode', 'box-z.' + a.split('.')[1], { text: OFFICE })).status).toBe(401)
    expect((await post(env, '/v1/geocode', `box-b.${a.split('.')[1]}`, { text: OFFICE })).status).toBe(401)
    expect((await call(env, '/v1/admin/usage', a)).status).toBe(401)
    expect(g.calls).toHaveLength(0)
    expect((await post(env, '/v1/geocode', a, { text: OFFICE })).status).toBe(200)
  })

  it('a revoked token is refused and no other box is affected', async () => {
    const a = await issue(env, 'box-a')
    const b = await issue(env, 'box-b')
    expect((await post(env, '/v1/admin/boxes/box-a/revoke', ADMIN, {})).status).toBe(200)
    expect((await post(env, '/v1/route', a, { origin: HOME, destination: OFFICE })).status).toBe(401)
    expect((await post(env, '/v1/route', b, { origin: HOME, destination: OFFICE })).status).toBe(200)
    // A new token brings it back; the revoked one stays dead.
    const a2 = await issue(env, 'box-a')
    expect((await post(env, '/v1/route', a2, { origin: HOME, destination: OFFICE })).status).toBe(200)
    expect((await post(env, '/v1/route', a, { origin: HOME, destination: OFFICE })).status).toBe(401)
  })

  it('passes nothing else through', async () => {
    const a = await issue(env, 'box-a')
    for (const [method, path] of [['GET', '/v1/geocode'], ['POST', '/v1/usage'], ['POST', '/v1/directions'], ['POST', '/maps/api/geocode/json'], ['POST', '/token'], ['GET', '/report']]) {
      expect((await call(env, path, a, { method, ...(method === 'POST' ? { body: '{}' } : {}) })).status).toBe(404)
    }
    expect((await post(env, '/v1/route', a, { origin: HOME, destination: OFFICE, mode: 'FLY' })).status).toBe(400)
    expect((await post(env, '/v1/geocode', a, { text: 'x'.repeat(301) })).status).toBe(400)
    expect(g.calls).toHaveLength(0)
  })
})

describe('maps proxy Worker: calls, quota, cost', () => {
  it('asks Google for a traffic-aware route with the departure time, and never sends the key to the box', async () => {
    const a = await issue(env, 'box-a')
    const departAt = new Date(env.clock.now + 3600_000).toISOString()
    const r = await post(env, '/v1/route', a, { origin: HOME, destination: OFFICE, departAt })
    const out = (await r.json()) as { result: { durationSeconds: number; staticDurationSeconds: number }; usd: number }
    expect(out.result).toMatchObject({ durationSeconds: 1520, staticDurationSeconds: 1200, distanceMeters: 31000, mode: 'DRIVE' })
    expect(out.usd).toBe(USD_PER_1000.route / 1000)
    const sent = JSON.parse(g.bodies[0])
    expect(sent).toMatchObject({ travelMode: 'DRIVE', routingPreference: 'TRAFFIC_AWARE', departureTime: departAt })
    expect(JSON.stringify(out)).not.toContain('google-key-on-the-worker')

    await post(env, '/v1/route', a, { origin: HOME, destination: OFFICE, mode: 'TRANSIT', departAt })
    const transit = JSON.parse(g.bodies[1])
    expect(transit.travelMode).toBe('TRANSIT')
    expect(transit.routingPreference).toBeUndefined()
  })

  it('refuses over quota with a clear error, per box', async () => {
    const a = await issue(env, 'box-a')
    const b = await issue(env, 'box-b')
    expect(await (await post(env, '/v1/admin/boxes/box-a/quota', ADMIN, { monthlyRequests: 2 })).json()).toEqual({ quota: 2 })
    expect((await post(env, '/v1/places', a, { text: CAFE })).status).toBe(200)
    expect((await post(env, '/v1/places', a, { text: CAFE })).status).toBe(200)
    const over = await post(env, '/v1/places', a, { text: CAFE })
    expect(over.status).toBe(429)
    expect(await over.json()).toMatchObject({ error: 'over_quota' })
    expect(g.calls).toHaveLength(2)
    expect((await post(env, '/v1/places', b, { text: CAFE })).status).toBe(200)

    // A new month starts a fresh count.
    env.clock.now = Date.parse('2026-12-01T00:00:01Z')
    expect((await post(env, '/v1/places', a, { text: CAFE })).status).toBe(200)
  })

  it('records requests and cost per box per month, and a box reads only its own', async () => {
    const a = await issue(env, 'box-a')
    const b = await issue(env, 'box-b')
    await post(env, '/v1/geocode', a, { text: OFFICE })
    await post(env, '/v1/route', a, { origin: HOME, destination: OFFICE })
    await post(env, '/v1/places', b, { text: CAFE })
    const usageA = (await (await call(env, '/v1/usage', a)).json()) as { month: string; requests: number; usd: number }
    expect(usageA).toMatchObject({ month: '2026-11', requests: 2, usd: (microUsdFor('geocode') + microUsdFor('route')) / 1e6, quota: 1000 })
    const all = (await (await call(env, '/v1/admin/usage?month=2026-11', ADMIN)).json()) as { boxes: Array<{ box: string; requests: number; usd: number }> }
    expect(all.boxes.map((x) => [x.box, x.requests, x.usd])).toEqual([['box-a', 2, 0.015], ['box-b', 1, 0.032]])
  })

  it('a failed Google call costs nothing but still counts toward the quota', async () => {
    const a = await issue(env, 'box-a')
    g.mode = 'down'
    const r = await post(env, '/v1/route', a, { origin: HOME, destination: OFFICE })
    expect(r.status).toBe(502)
    expect(await r.json()).toEqual({ error: 'upstream', usd: 0 })
    expect(await (await call(env, '/v1/usage', a)).json()).toMatchObject({ requests: 1, usd: 0 })
  })
})

describe('maps proxy Worker: shared daily safeguards', () => {
  it('uses the three local defaults and protects the admin report', async () => {
    const a = await issue(env, 'box-a')
    expect((await call(env, '/v1/admin/daily-usage', a)).status).toBe(401)
    const report = await dailyUsage(env)
    expect(report.day).toBe(losAngelesDay(env.clock.now))
    expect(report.calls.geocode.limit).toBe(100)
    expect(report.calls.route.limit).toBe(200)
    expect(report.calls.places.limit).toBe(100)
    expect(report.calls.geocode.boxLimit).toBe(1000)
    expect(report.calls.route.boxLimit).toBe(1000)
    expect(report.calls.places.boxLimit).toBe(1000)
  })

  it('atomically reserves the shared cap across boxes and attributes only forwarded calls', async () => {
    env.PLACES_DAILY_LIMIT = '3'
    const a = await issue(env, 'box-a')
    const b = await issue(env, 'box-b')
    const responses = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      post(env, '/v1/places', i % 2 ? b : a, { text: CAFE + i })))

    expect(responses.filter((r) => r.status === 200)).toHaveLength(3)
    expect(responses.filter((r) => r.status === 429)).toHaveLength(7)
    expect(g.calls).toHaveLength(3)
    const daily = await dailyUsage(env)
    expect(daily.day).toBe(losAngelesDay(env.clock.now))
    expect(daily.calls.places).toMatchObject({ requests: 3, limit: 3 })
    expect(Object.values(daily.calls.places.boxes).reduce((sum, n) => sum + n, 0)).toBe(3)
    const usageA = (await (await call(env, '/v1/usage', a)).json()) as { requests: number }
    const usageB = (await (await call(env, '/v1/usage', b)).json()) as { requests: number }
    expect(usageA.requests + usageB.requests).toBe(3)
  })

  it('isolates per-box limits and atomically enforces concurrent requests from one box', async () => {
    env.PLACES_DAILY_LIMIT = '10'
    env.BOX_PLACES_DAILY_LIMIT = '2'
    const a = await issue(env, 'box-a')
    const b = await issue(env, 'box-b')
    const responses = await Promise.all([
      ...Array.from({ length: 8 }, (_, i) => post(env, '/v1/places', a, { text: `${CAFE} a${i}` })),
      ...Array.from({ length: 3 }, (_, i) => post(env, '/v1/places', b, { text: `${CAFE} b${i}` })),
    ])

    expect(responses.filter((r) => r.status === 200)).toHaveLength(4)
    expect(responses.filter((r) => r.status === 429)).toHaveLength(7)
    expect(g.calls).toHaveLength(4)
    const daily = await dailyUsage(env)
    expect(daily.calls.places).toMatchObject({
      requests: 4,
      limit: 10,
      boxLimit: 2,
      boxes: { 'box-a': 2, 'box-b': 2 },
    })
    const usageA = (await (await call(env, '/v1/usage', a)).json()) as { requests: number }
    const usageB = (await (await call(env, '/v1/usage', b)).json()) as { requests: number }
    expect(usageA.requests).toBe(2)
    expect(usageB.requests).toBe(2)
  })

  it('a monthly refusal does not consume a daily reservation', async () => {
    env.ROUTES_DAILY_LIMIT = '1'
    const a = await issue(env, 'box-a')
    await post(env, '/v1/admin/boxes/box-a/quota', ADMIN, { monthlyRequests: 0 })
    expect((await post(env, '/v1/route', a, { origin: HOME, destination: OFFICE })).status).toBe(429)
    expect((await dailyUsage(env)).calls.route.requests).toBe(0)
  })

  it('fails closed when daily configuration or durable counter storage fails', async () => {
    env.PLACES_DAILY_LIMIT = 'not-a-number'
    const a = await issue(env, 'box-a')
    expect((await post(env, '/v1/places', a, { text: CAFE })).status).toBe(503)
    expect(g.calls).toHaveLength(0)
    expect(await (await call(env, '/v1/usage', a)).json()).toMatchObject({ requests: 0 })

    env.PLACES_DAILY_LIMIT = '2'
    env.dailyFaults.get = true
    expect((await post(env, '/v1/places', a, { text: CAFE })).status).toBe(503)
    expect(g.calls).toHaveLength(0)
    expect(await (await call(env, '/v1/usage', a)).json()).toMatchObject({ requests: 0 })

    env.dailyFaults.get = false
    env.dailyFaults.put = true
    expect((await post(env, '/v1/places', a, { text: CAFE })).status).toBe(503)
    expect(g.calls).toHaveLength(0)
    env.dailyFaults.put = false
  })

  it('fails closed when any call type has missing or invalid per-box configuration', async () => {
    const a = await issue(env, 'box-a')
    const cases = [
      { path: '/v1/geocode', body: { text: OFFICE }, field: 'BOX_GEOCODING_DAILY_LIMIT' },
      { path: '/v1/route', body: { origin: HOME, destination: OFFICE }, field: 'BOX_ROUTES_DAILY_LIMIT' },
      { path: '/v1/places', body: { text: CAFE }, field: 'BOX_PLACES_DAILY_LIMIT' },
    ] as const

    for (const test of cases) {
      const valid = env[test.field]
      env[test.field] = undefined
      expect((await post(env, test.path, a, test.body)).status).toBe(503)
      env[test.field] = '-1'
      expect((await post(env, test.path, a, test.body)).status).toBe(503)
      env[test.field] = valid
    }
    expect(g.calls).toHaveLength(0)
    expect(await (await call(env, '/v1/usage', a)).json()).toMatchObject({ requests: 0 })
  })

  it('authenticates and validates before reserving, while cache hits reserve nothing', async () => {
    env.GEOCODING_DAILY_LIMIT = '1'
    const a = await issue(env, 'box-a')
    expect((await post(env, '/v1/geocode', 'box-a.wrong', { text: OFFICE })).status).toBe(401)
    expect((await post(env, '/v1/geocode', a, { text: '' })).status).toBe(400)
    expect((await dailyUsage(env)).calls.geocode.requests).toBe(0)

    expect((await post(env, '/v1/geocode', a, { text: OFFICE })).status).toBe(200)
    const cached = await post(env, '/v1/geocode', a, { text: OFFICE.toUpperCase() })
    expect(await cached.json()).toMatchObject({ cached: true })
    const day = losAngelesDay(env.clock.now)
    expect((await dailyUsage(env)).calls.geocode.requests).toBe(1)
    const explicit = await dailyUsage(env, day)
    expect(explicit.day).toBe(day)
    expect(explicit.calls.geocode.requests).toBe(1)
    expect((await dailyUsage(env, '2026-11-09')).calls.geocode.requests).toBe(0)
    expect(g.calls).toHaveLength(1)
  })

  it('rolls over on the Los Angeles calendar day through spring and fall DST', async () => {
    env.PLACES_DAILY_LIMIT = '10'
    env.BOX_PLACES_DAILY_LIMIT = '1'
    const a = await issue(env, 'box-a')
    env.clock.now = Date.parse('2026-03-08T07:59:00Z')
    expect(losAngelesDay(env.clock.now)).toBe('2026-03-07')
    expect((await post(env, '/v1/places', a, { text: `${CAFE} spring 1` })).status).toBe(200)
    env.clock.now = Date.parse('2026-03-08T08:00:00Z')
    expect(losAngelesDay(env.clock.now)).toBe('2026-03-08')
    expect((await post(env, '/v1/places', a, { text: `${CAFE} spring 2` })).status).toBe(200)
    expect((await dailyUsage(env, '2026-03-07')).calls.places.requests).toBe(1)
    expect((await dailyUsage(env)).calls.places.requests).toBe(1)

    env.clock.now = Date.parse('2026-11-01T08:30:00Z')
    expect(losAngelesDay(env.clock.now)).toBe('2026-11-01')
    expect((await post(env, '/v1/places', a, { text: `${CAFE} fall 1` })).status).toBe(200)
    env.clock.now = Date.parse('2026-11-01T09:30:00Z')
    expect(losAngelesDay(env.clock.now)).toBe('2026-11-01')
    expect((await post(env, '/v1/places', a, { text: `${CAFE} fall 2` })).status).toBe(429)
    env.clock.now = Date.parse('2026-11-02T08:00:00Z')
    expect((await post(env, '/v1/places', a, { text: `${CAFE} fall 3` })).status).toBe(200)
  })

  it('stores each 75, 90 and 100 percent threshold event once per call and day', async () => {
    env.GEOCODING_DAILY_LIMIT = '4'
    const a = await issue(env, 'box-a')
    for (let i = 0; i < 4; i++) {
      expect((await post(env, '/v1/geocode', a, { text: `${OFFICE} ${i}` })).status).toBe(200)
    }
    expect((await post(env, '/v1/geocode', a, { text: `${OFFICE} over` })).status).toBe(429)
    const report = await dailyUsage(env)
    expect(report.day).toBe(losAngelesDay(env.clock.now))
    expect(report.calls.geocode.events.map((event) => event.threshold)).toEqual([75, 90, 100])
    expect(new Set(report.calls.geocode.events.map((event) => event.id)).size).toBe(3)
    const thresholdLogs = logs.filter((line) => line.includes('"event":"maps_daily_threshold"'))
    expect(thresholdLogs).toHaveLength(3)
    const path = `/v1/alerts/daily?day=${report.day}`
    expect((await call(env, path, 'alerts-secret')).status).toBe(401)
    env.ALERTS_TOKEN_SHA256 = await sha256Hex('alerts-secret')
    expect((await call(env, path, ADMIN)).status).toBe(401)
    expect((await call(env, '/v1/admin/daily-usage', 'alerts-secret')).status).toBe(401)
    expect((await call(env, '/v1/alerts/daily?day=2026-02-30', 'alerts-secret')).status).toBe(400)
    expect((await call(env, '/v1/alerts/daily', 'alerts-secret')).status).toBe(400)
    expect((await call(env, path, 'alerts-secret', { method: 'POST' })).status).toBe(404)
    const alerts = await (await call(env, path, 'alerts-secret')).json() as { day: string; events: Array<Record<string, unknown>> }
    expect(alerts.day).toBe(report.day)
    expect(alerts.events.map(e => e.threshold)).toEqual([75, 90, 100])
    expect(alerts.events.every(e => !('box' in e))).toBe(true)
    env.dailyFaults.get = true
    expect((await call(env, path, 'alerts-secret')).status).toBe(503)
  })
})

describe('maps proxy Worker: geocode cache', () => {
  it('serves a repeat lookup from the cache, free, for up to 30 days', async () => {
    const a = await issue(env, 'box-a')
    const first = (await (await post(env, '/v1/geocode', a, { text: OFFICE })).json()) as { cached?: boolean; usd: number }
    expect(first.cached).toBeUndefined()
    const second = (await (await post(env, '/v1/geocode', a, { text: `  ${OFFICE.toUpperCase()} ` })).json()) as { cached: boolean; usd: number; result: unknown }
    expect(second).toMatchObject({ cached: true, usd: 0, result: { lat: 43.65, lng: -79.38 } })
    expect(g.calls).toHaveLength(1)
    expect(await (await call(env, '/v1/usage', a)).json()).toMatchObject({ requests: 1, cacheHits: 1 })

    env.clock.now += CACHE_TTL_MS
    await post(env, '/v1/geocode', a, { text: OFFICE })
    expect(g.calls).toHaveLength(2)
  })

  it('one box never sees another box\'s lookups', async () => {
    const a = await issue(env, 'box-a')
    const b = await issue(env, 'box-b')
    await post(env, '/v1/geocode', a, { text: HOME })
    const fromB = (await (await post(env, '/v1/geocode', b, { text: HOME })).json()) as { cached?: boolean }
    expect(fromB.cached).toBeUndefined()
    expect(g.calls).toHaveLength(2)
  })

  it('the daily cron drops entries older than 30 days', async () => {
    const a = await issue(env, 'box-a')
    await post(env, '/v1/geocode', a, { text: OFFICE })
    env.clock.now += CACHE_TTL_MS + 1
    await worker.scheduled({}, env)
    expect(logs.some((l) => l.includes('"dropped":1'))).toBe(true)
  })
})

describe('no addresses in any log line', () => {
  it('the Worker and the box log box, call, status and cost only', async () => {
    const a = await issue(env, 'box-a')
    const client = createMapsClient({ proxyUrl: 'https://maps.test', proxyToken: a }, { fetch: viaWorker(env), recordSpend: (u) => spend.push(u) })
    await client.geocode(HOME)
    await client.geocode(HOME)
    await client.route({ origin: HOME, destination: CAFE, departAt: new Date(env.clock.now + 600_000) })
    await client.placeSearch(CAFE)
    g.mode = 'down'
    await client.route({ origin: HOME, destination: OFFICE })
    g.mode = 'empty'
    await client.geocode('Room 4B, 100 Nowhere Rd')
    await post(env, '/v1/admin/boxes/box-a/revoke', ADMIN, {})
    await client.placeSearch(CAFE)
    expect(logs.length).toBeGreaterThan(5)
    const all = logs.join('\n').toLowerCase()
    for (const secret of [HOME, OFFICE, CAFE, 'Private Lane', 'Oakville', 'Starbucks', 'King', 'Nowhere', '199 Bay', '43.6', 'google-key-on-the-worker', a.split('.')[1]]) {
      expect(all).not.toContain(secret.toLowerCase())
    }
    for (const line of logs.filter((l) => l.startsWith('{"box"'))) {
      expect(Object.keys(JSON.parse(line)).sort()).toEqual(expect.arrayContaining(['box', 'call', 'status', 'usd']))
      expect(Object.keys(JSON.parse(line)).every((k) => ['box', 'call', 'status', 'usd', 'cached'].includes(k))).toBe(true)
    }
  })
})

describe('box maps client', () => {
  it('hosted: goes through the Worker, records each call\'s cost, credits Google', async () => {
    const a = await issue(env, 'box-a')
    const client = createMapsClient({ proxyUrl: 'https://maps.test/', proxyToken: a, googleKey: 'ignored-on-hosted' }, { fetch: viaWorker(env), recordSpend: (u) => spend.push(u) })
    expect(client.mode).toBe('proxy')
    expect(client.attribution).toBe(GOOGLE_ATTRIBUTION)
    expect(await client.geocode(OFFICE)).toEqual({ ok: true, value: { lat: 43.65, lng: -79.38, address: OFFICE } })
    expect(await client.geocode(OFFICE)).toMatchObject({ ok: true })
    const route = await client.route({ origin: { lat: 43.4, lng: -79.7 }, destination: OFFICE, mode: 'WALK' })
    expect(route).toMatchObject({ ok: true, value: { durationSeconds: 1520, mode: 'WALK' } })
    expect(await client.placeSearch(CAFE)).toMatchObject({ ok: true, value: [{ name: 'Starbucks', lat: 43.648 }] })
    expect(spend).toEqual([0.005, 0.01, 0.032])
    expect(await client.usage()).toMatchObject({ ok: true, value: { requests: 3, usd: 0.047 } })
    expect(g.calls.every((u) => !u.includes('ignored-on-hosted'))).toBe(true)
  })

  it('hosted: bad token, revoked token and over quota come back as reasons, not throws', async () => {
    const a = await issue(env, 'box-a')
    const bad = createMapsClient({ proxyUrl: 'https://maps.test', proxyToken: 'box-a.nope' }, { fetch: viaWorker(env) })
    expect(await bad.route({ origin: HOME, destination: OFFICE })).toEqual({ ok: false, reason: 'unauthorized' })
    const client = createMapsClient({ proxyUrl: 'https://maps.test', proxyToken: a }, { fetch: viaWorker(env), recordSpend: () => {} })
    await post(env, '/v1/admin/boxes/box-a/quota', ADMIN, { monthlyRequests: 0 })
    expect(await client.route({ origin: HOME, destination: OFFICE })).toEqual({ ok: false, reason: 'over_quota' })
    await post(env, '/v1/admin/boxes/box-a/revoke', ADMIN, {})
    expect(await client.route({ origin: HOME, destination: OFFICE })).toEqual({ ok: false, reason: 'unauthorized' })
    expect(TRAVEL_TIME_UNAVAILABLE).toBe('travel time not available')
  })

  it('gives up within the time limit when the Worker or Google hangs', async () => {
    expect(MAPS_TIMEOUT_MS).toBe(5000)
    const hang = (() => new Promise(() => {})) as unknown as typeof fetch
    const proxied = createMapsClient({ proxyUrl: 'https://maps.test', proxyToken: 'box-a.x' }, { fetch: hang, timeoutMs: 50 })
    const t0 = Date.now()
    expect(await proxied.route({ origin: HOME, destination: OFFICE })).toEqual({ ok: false, reason: 'timeout' })
    expect(Date.now() - t0).toBeLessThan(1000)

    g.mode = 'hang'
    const direct = createMapsClient({ googleKey: 'customer-key' }, { fetch: fakeGoogle(g), timeoutMs: 50 })
    expect(await direct.geocode(OFFICE)).toEqual({ ok: false, reason: 'timeout' })

    const down = createMapsClient({ proxyUrl: 'https://maps.test', proxyToken: 'box-a.x' }, { fetch: (async () => { throw new TypeError('fetch failed') }) as typeof fetch })
    expect(await down.placeSearch(CAFE)).toEqual({ ok: false, reason: 'upstream' })
  })

  it('self-install: calls Google with the customer\'s own key and meters nothing', async () => {
    const client = createMapsClient({ googleKey: 'customer-key' }, { fetch: fakeGoogle(g), recordSpend: (u) => spend.push(u), now: () => env.clock.now })
    expect(client.mode).toBe('direct')
    expect(client.attribution).toBe(GOOGLE_ATTRIBUTION)
    expect(await client.geocode(OFFICE)).toMatchObject({ ok: true, value: { lat: 43.65 } })
    expect(await client.route({ origin: HOME, destination: OFFICE, departAt: new Date(env.clock.now + 3600_000) })).toMatchObject({ ok: true, value: { durationSeconds: 1520 } })
    expect(await client.placeSearch(CAFE)).toMatchObject({ ok: true })
    expect(g.calls[0]).toMatch(/^https:\/\/maps\.googleapis\.com\/maps\/api\/geocode\/json\?.*key=customer-key/)
    expect(g.calls[1]).toBe('https://routes.googleapis.com/directions/v2:computeRoutes')
    expect(g.calls[2]).toBe('https://places.googleapis.com/v1/places:searchText')
    expect(spend).toEqual([])
    expect(await client.usage()).toEqual({ ok: false, reason: 'not_configured' })
  })

  it('nothing configured, or an unbuilt provider: not available, never a throw', async () => {
    const f = vi.fn() as unknown as typeof fetch
    for (const cfg of [{}, { proxyUrl: 'https://maps.test' }, { googleKey: 'k', provider: 'mapbox' }]) {
      const client = createMapsClient(cfg, { fetch: f })
      expect(client.mode).toBe('off')
      expect(client.attribution).toBeNull()
      expect(await client.geocode(OFFICE)).toEqual({ ok: false, reason: 'not_configured' })
      expect(await client.route({ origin: HOME, destination: OFFICE })).toEqual({ ok: false, reason: 'not_configured' })
      expect(await client.placeSearch(CAFE)).toEqual({ ok: false, reason: 'not_configured' })
    }
    expect(f).not.toHaveBeenCalled()
  })
})

describe('maps spend counts toward the monthly allowance', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'maps-spend-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('adds to this month\'s total on a managed box and keeps the maps part apart', () => {
    const now = new Date('2026-11-10T12:00:00Z')
    recordMapsSpend(0.01, { storeDir: dir, now })
    expect(readAiUsage(dir)).toBeNull()
    writeFileSync(join(dir, MANAGED_AI_FILE), JSON.stringify({ capUsd: 40 }))
    writeFileSync(join(dir, AI_USAGE_FILE), JSON.stringify({ month: '2026-11', usd: 12.5 }))
    recordMapsSpend(0.01, { storeDir: dir, now })
    recordMapsSpend(0.032, { storeDir: dir, now })
    expect(JSON.parse(readFileSync(join(dir, AI_USAGE_FILE), 'utf8'))).toEqual({ month: '2026-11', usd: 12.542, mapsUsd: 0.042, capUsd: 40 })
  })
})

describe('provisioning a box token', () => {
  it('passes the token on stdin, never in the script text', () => {
    const s = connectScript('https://havn-maps.example.workers.dev', 'havn-leif.secretvalue')
    expect(s).not.toContain('secretvalue')
    expect(s).toContain('vault-cli.js set MAPS_PROXY_TOKEN')
  })

  it.skipIf(!CAN_RUN_BOX_SCRIPTS)('puts the token and URL in the vault and never creates .env, so web setup still runs (card #301)', () => {
    const box = fakeBox()
    try {
      const r = box.run(connectScript('https://havn-maps.example.workers.dev', 'havn-leif.secretvalue', box.dir))
      expect(r.code, r.stderr).toBe(0)
      expect(box.vault()).toEqual({ MAPS_PROXY_TOKEN: 'havn-leif.secretvalue', MAPS_PROXY_URL: 'https://havn-maps.example.workers.dev' })
      expect(box.env()).toBeNull()
    } finally {
      box.cleanup()
    }
  })

  it.skipIf(!CAN_RUN_BOX_SCRIPTS)('on a box set up before #301, drops the old .env URL line and keeps everything else', () => {
    const box = fakeBox()
    try {
      writeFileSync(join(box.dir, '.env'), 'BOT_TOKEN=abc\nMAPS_PROXY_URL=https://old.example\nTZ=America/Toronto\n')
      const r = box.run(connectScript('https://havn-maps.example.workers.dev', 'tok', box.dir))
      expect(r.code, r.stderr).toBe(0)
      expect(box.env()).toBe('BOT_TOKEN=abc\nTZ=America/Toronto\n')
      expect(box.vault().MAPS_PROXY_URL).toBe('https://havn-maps.example.workers.dev')
    } finally {
      box.cleanup()
    }
  })
})

describe('maps-token on the locked layout (card #308)', () => {
  const URL = 'https://havn-maps.example.workers.dev'
  const admin = { url: `${URL}/`, adminToken: 'a', fetch: (async () => new Response(JSON.stringify({ token: 'tok' }))) as unknown as typeof fetch }

  function runners(answer: 'locked' | 'old' | null) {
    const havn: string[] = []
    const rootScripts: string[] = []
    const runOnBox = async (_h: string, script: string) => { havn.push(script); return { code: 0 } }
    const rootOnBox = async (_h: string, script: string) => {
      rootScripts.push(script)
      if (script === LAYOUT_PROBE) return answer === null ? { code: 255, out: '' } : { code: 0, out: `${answer}\n` }
      return { code: 0, out: '' }
    }
    return { havn, rootScripts, runOnBox, rootOnBox }
  }

  it('a locked box: vault as havn without touching .env, then havn.env through env-set', async () => {
    const r = runners('locked')
    await connectBox(admin, 'havn-x', 'box', r.runOnBox, r.rootOnBox)
    expect(r.havn).toEqual([connectScript(URL, 'tok', '$HOME/havn', false)])
    expect(r.havn[0]).not.toContain('.env')
    expect(r.rootScripts).toEqual([LAYOUT_PROBE, lockedEnvScript(URL)])
    expect(lockedEnvScript(URL)).toContain(`| /usr/bin/node ${ROOT_TOOL} env-set`)
    expect(lockedEnvScript(URL)).not.toContain('/home/havn')
  })

  it('an old box: today\'s havn-side .env edit, nothing as root after the probe', async () => {
    const r = runners('old')
    await connectBox(admin, 'havn-x', 'box', r.runOnBox, r.rootOnBox)
    expect(r.havn).toEqual([connectScript(URL, 'tok')])
    expect(r.rootScripts).toEqual([LAYOUT_PROBE])
  })

  it('refuses a URL or token that is not a plain one, before writing anything', async () => {
    const r = runners('locked')
    await expect(connectBox({ ...admin, url: 'https://m.example/a b' }, 'havn-x', 'box', r.runOnBox, r.rootOnBox)).rejects.toThrow(/nothing was sent/)
    expect(r.rootScripts).toEqual([])
    const bad = { ...admin, fetch: (async () => new Response(JSON.stringify({ token: 'a\nMAPS_PROXY_URL=https://evil.example' }))) as unknown as typeof fetch }
    await expect(connectBox(bad, 'havn-x', 'box', r.runOnBox, r.rootOnBox)).rejects.toThrow(/nothing was sent/)
    expect(r.havn).toEqual([])
  })

  it('a box it cannot ask gets no new token', async () => {
    const r = runners(null)
    let fetched = false
    const a = { ...admin, fetch: (async () => { fetched = true; return new Response('{}') }) as unknown as typeof fetch }
    await expect(connectBox(a, 'havn-x', 'box', r.runOnBox, r.rootOnBox)).rejects.toThrow(/Nothing was changed/)
    expect(fetched).toBe(false)
  })

  it.skipIf(!CAN_RUN_BOX_SCRIPTS)('the root script updates an existing MAPS_PROXY_URL line only, and never creates havn.env', () => {
    const d = mkdtempSync(join(tmpdir(), 'maps-locked-'))
    try {
      const got = join(d, 'stdin.txt')
      const tool = join(d, 'tool.cjs')
      writeFileSync(tool, `require('node:fs').writeFileSync(${JSON.stringify(got)}, require('node:fs').readFileSync(0))\n`)
      const envFile = join(d, 'havn.env')
      const run = () => spawnSync('bash', ['-s'], { input: lockedEnvScript(URL, tool, process.execPath, envFile), encoding: 'utf-8' })
      expect(run().status).toBe(0)
      expect(() => readFileSync(got)).toThrow()
      writeFileSync(envFile, 'TIMEZONE=UTC\n')
      expect(run().status).toBe(0)
      expect(() => readFileSync(got)).toThrow()
      writeFileSync(envFile, 'TIMEZONE=UTC\nMAPS_PROXY_URL=https://old.example\n')
      expect(run().status).toBe(0)
      expect(readFileSync(got, 'utf-8')).toBe(`MAPS_PROXY_URL=${URL}\n`)
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })

  it.skipIf(!CAN_RUN_BOX_SCRIPTS)('the havn script with editEnv off leaves .env alone', () => {
    const box = fakeBox()
    try {
      writeFileSync(join(box.dir, '.env'), 'MAPS_PROXY_URL=https://old.example\n')
      const r = box.run(connectScript(URL, 'tok', box.dir, false))
      expect(r.code, r.stderr).toBe(0)
      expect(box.env()).toBe('MAPS_PROXY_URL=https://old.example\n')
    } finally {
      box.cleanup()
    }
  })
})

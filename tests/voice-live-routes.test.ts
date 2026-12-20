/**
 * tests/voice-live-routes.test.ts
 *
 * The live voice page and its API sit behind the same sign-in as /voice: a
 * /voice ui link traded for a session cookie, or the operator bearer. Every
 * live session bills per second and runs agent turns, so an anonymous caller
 * must get nowhere. No real OpenAI call is made: the tests stop at auth and
 * input validation, and at the "no key" answer.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { startOnFreePort } from './helpers/free-port.js'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { request as httpRequest } from 'node:http'

// Read at import time, so set before anything loads config.js or db.js.
const STORE = mkdtempSync(join(tmpdir(), 'havn-voice-live-'))
process.env['AGENT_STORE_DIR'] = STORE
process.env['HTTP_BEARER_TOKEN'] = 'operator-token-for-live-tests'
delete process.env['OPENAI_API_KEY']

let mintVoiceLink: typeof import('../src/voice-links.js').mintVoiceLink
let VOICE_COOKIE: string

beforeAll(async () => {
  const db = await import('../src/db.js')
  db.initDatabase()
  mintVoiceLink = (await import('../src/voice-links.js')).mintVoiceLink
  VOICE_COOKIE = (await import('../src/voice-sessions.js')).VOICE_COOKIE
})

afterAll(async () => {
  try {
    const { getDb } = await import('../src/db.js')
    getDb().close()
  } catch {
    // no handle to close
  }
  try {
    rmSync(STORE, { recursive: true, force: true })
  } catch {
    // a temp dir that outlives the run is not worth failing over
  }
})

async function withServer(fn: (port: number) => Promise<void>): Promise<void> {
  const server = await import('../src/http-server.js')
  const { stopHttpServer } = server
  const port = await startOnFreePort(server)
  try {
    await fn(port)
  } finally {
    await stopHttpServer()
  }
}

async function signedInCookie(port: number, chatId: string): Promise<string> {
  const link = mintVoiceLink(chatId)
  const resp = await fetch(`http://127.0.0.1:${port}/api/voice-session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: link.token }),
  })
  const line = resp.headers.getSetCookie().find((c) => c.startsWith(`${VOICE_COOKIE}=`)) ?? ''
  return line.split(';')[0] ?? ''
}

async function fullAccess(chatId: string): Promise<void> {
  const db = await import('../src/db.js')
  db.addAuthorizedChat(chatId, null, 'owner')
  db.setAuthorizedChatLevel(chatId, 'full')
}

/** Send the headers and half the body, run `between`, then send the rest. */
function postHeld(port: number, path: string, headers: Record<string, string>, body: string, between: () => void): Promise<{ status: number; body: string }> {
  return new Promise((done, fail) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)), ...headers } }, (res) => {
      let text = ''
      res.on('data', (d) => { text += d })
      res.on('end', () => done({ status: res.statusCode ?? 0, body: text }))
    })
    req.on('error', fail)
    req.write(body.slice(0, 5))
    setTimeout(() => { between(); req.end(body.slice(5)) }, 100)
  })
}

describe('/voice/live', () => {
  it('refuses the page to someone with neither a link nor a session', async () => {
    await withServer(async (port) => {
      expect((await fetch(`http://127.0.0.1:${port}/voice/live`)).status).toBe(403)
    })
  })

  it('serves the page to a browser already signed in on /voice', async () => {
    await withServer(async (port) => {
      const cookie = await signedInCookie(port, 'chat-live-page')
      const resp = await fetch(`http://127.0.0.1:${port}/voice/live`, { headers: { Cookie: cookie } })
      expect(resp.status).toBe(200)
      expect(await resp.text()).toContain('/api/live/session')
    })
  })
})

describe('/api/live/*', () => {
  it('rejects an anonymous session request before reading it', async () => {
    await withServer(async (port) => {
      const resp = await fetch(`http://127.0.0.1:${port}/api/live/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sdp: 'v=0' }),
      })
      expect(resp.status).toBe(401)
      expect((await fetch(`http://127.0.0.1:${port}/api/live/status`)).status).toBe(401)
    })
  })

  it('validates the body for a signed-in caller', async () => {
    await withServer(async (port) => {
      const cookie = await signedInCookie(port, 'chat-live-validate')
      const post = (body: string) =>
        fetch(`http://127.0.0.1:${port}/api/live/session`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body,
        })
      const bad = await post('{not json')
      expect(bad.status).toBe(400)
      expect((await bad.json()).error).toBe('invalid_json')
      const empty = await post(JSON.stringify({ sdp: '  ' }))
      expect(empty.status).toBe(400)
      expect((await empty.json()).error).toBe('sdp_required')
    })
  })

  it('starts no call when the chat lost access while its request was still arriving (card #293)', async () => {
    const { revokeVoiceSessions } = await import('../src/voice-sessions.js')
    await withServer(async (port) => {
      await fullAccess('chat-live-held')
      const cookie = await signedInCookie(port, 'chat-live-held')
      const body = JSON.stringify({ sdp: 'v=0' })
      expect((await postHeld(port, '/api/live/session', { Cookie: cookie }, body, () => {})).status).toBe(503)
      expect((await postHeld(port, '/api/live/session', { Cookie: cookie }, body, () => { revokeVoiceSessions('chat-live-held') })).status).toBe(401)
      // Also when only the level changed, because taking the sign-in back failed.
      const kept = await signedInCookie(port, 'chat-live-held')
      const { setAuthorizedChatLevel } = await import('../src/db.js')
      expect((await postHeld(port, '/api/live/session', { Cookie: kept }, body, () => { setAuthorizedChatLevel('chat-live-held', 'limited') })).status).toBe(401)
    })
  })

  it.each(['/v1/chat/completions', '/api/speak', '/api/voice'])('%s does nothing once the sign-in went while the body was arriving (card #293)', async (path) => {
    const { revokeVoiceSessions } = await import('../src/voice-sessions.js')
    await withServer(async (port) => {
      const cookie = await signedInCookie(port, 'chat-live-body')
      const r = await postHeld(port, path, { Cookie: cookie }, JSON.stringify({ messages: [] }), () => { revokeVoiceSessions('chat-live-body') })
      expect(r.status).toBe(401)
    })
  })

  it('a voice answer the privacy filter blocks leaves nothing tracked as running (card #293)', async () => {
    const { abortVoiceRuns } = await import('../src/voice-conversations.js')
    const { setChatPrivacy } = await import('../src/privacy/store.js')
    await withServer(async (port) => {
      const cookie = await signedInCookie(port, 'chat-live-private')
      setChatPrivacy('chat-live-private', true)
      try {
        const r = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ stream: false, messages: [{ role: 'user', content: 'hi' }] }),
        })
        expect(r.status).toBe(200)
        expect(abortVoiceRuns('chat-live-private')).toBe(0)
      } finally {
        setChatPrivacy('chat-live-private', false)
      }
    })
  })

  it('says live voice is off, rather than failing upstream, when the box has no OpenAI key', async () => {
    await withServer(async (port) => {
      await fullAccess('chat-live-nokey')
      const cookie = await signedInCookie(port, 'chat-live-nokey')
      const status = await fetch(`http://127.0.0.1:${port}/api/live/status`, { headers: { Cookie: cookie } })
      expect(status.status).toBe(200)
      const info = await status.json()
      expect(info.enabled).toBe(false)
      expect(info.voices).toContain(info.defaultVoice)

      const resp = await fetch(`http://127.0.0.1:${port}/api/live/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ sdp: 'v=0' }),
      })
      expect(resp.status).toBe(503)
      expect((await resp.json()).error).toBe('openai_not_configured')
    })
  })
})

describe('/api/live/calls and /api/live/end (#190, #193)', () => {
  function writeCall(chat: string, id: string, said: string) {
    const dir = join(STORE, 'voice-transcripts', chat)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${id}.md`), ['# Voice call', '', '- Started: 2026-10-05T14:00:00.000Z', '- Seconds: 90', '', `**User:** ${said}`, '', '**Assistant:** Done.', ''].join('\n'))
  }

  it('refuses the call list, a transcript and the end signal to an anonymous caller', async () => {
    await withServer(async (port) => {
      expect((await fetch(`http://127.0.0.1:${port}/api/live/calls`)).status).toBe(401)
      expect((await fetch(`http://127.0.0.1:${port}/api/live/calls/x`)).status).toBe(401)
      expect((await fetch(`http://127.0.0.1:${port}/api/live/end`, { method: 'POST', body: '{}' })).status).toBe(401)
    })
  })

  it('lists, opens and deletes only the signed-in chat\'s own calls', async () => {
    writeCall('chat-calls-mine', '2026-10-05-10-00-aaaaaa', 'What is on my calendar today?')
    writeCall('chat-calls-other', '2026-10-05-11-00-bbbbbb', 'Something private to another chat')
    await withServer(async (port) => {
      const cookie = await signedInCookie(port, 'chat-calls-mine')
      const get = (path: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${port}${path}`, { ...init, headers: { Cookie: cookie } })
      const list = await (await get('/api/live/calls')).json()
      expect(list.calls.map((c: { title: string }) => c.title)).toEqual(['What is on my calendar today?'])
      expect(list.calls[0].seconds).toBe(90)
      const one = await get('/api/live/calls/2026-10-05-10-00-aaaaaa')
      expect(one.status).toBe(200)
      expect((await one.json()).turns).toHaveLength(2)
      expect((await get('/api/live/calls/2026-10-05-11-00-bbbbbb')).status).toBe(404)
      expect((await get('/api/live/calls/2026-10-05-11-00-bbbbbb', { method: 'DELETE' })).status).toBe(404)
      expect((await get('/api/live/calls/2026-10-05-10-00-aaaaaa', { method: 'DELETE' })).status).toBe(200)
      expect((await (await get('/api/live/calls')).json()).calls).toEqual([])
    })
  })

  it('refuses an oversized end signal without buffering it', async () => {
    await withServer(async (port) => {
      const cookie = await signedInCookie(port, 'chat-live-end-big')
      const resp = await fetch(`http://127.0.0.1:${port}/api/live/end`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ sessionId: 'x'.repeat(50_000) }),
      })
      expect(resp.status).toBe(404)
    })
  })

  it('answers 404 to an end signal for a call that is not open, without erroring', async () => {
    await withServer(async (port) => {
      const cookie = await signedInCookie(port, 'chat-live-end')
      const resp = await fetch(`http://127.0.0.1:${port}/api/live/end`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', Cookie: cookie },
        body: JSON.stringify({ sessionId: 'sess_not_open' }),
      })
      expect(resp.status).toBe(404)
    })
  })
})

describe('the hosted edge', () => {
  it('proxies the live page and API when the voice UI is on', async () => {
    const { buildCaddyfile } = await import('../src/deploy/teams-edge.js')
    const caddy = buildCaddyfile('havn.example.com', { voice: true })
    expect(caddy).toContain('/voice/live')
    expect(caddy).toContain('/api/live/session')
    expect(caddy).toContain('/api/live/status')
    expect(caddy).toContain('/api/live/end')
    expect(caddy).toContain('/api/live/calls /api/live/calls/*')
  })

  it('exposes none of it when the voice UI is off', async () => {
    const { buildCaddyfile } = await import('../src/deploy/teams-edge.js')
    const caddy = buildCaddyfile('havn.example.com', { voice: false })
    expect(caddy).not.toContain('/api/live/')
    expect(caddy).not.toContain('/voice/live')
  })
})

/** REVIEW_LINK=on, through the real web chat: a reviewer's session cannot get itself another way in. */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startOnFreePort } from './helpers/free-port.js'

vi.mock('../src/config.js', async (orig) => ({
  ...(await orig<typeof import('../src/config.js')>()),
  PRIMARY_CHAT_ID: '4242',
  PUBLIC_HOSTNAME: 'demo.example.com',
  REVIEW_LINK: true,
}))
vi.mock('../src/bot.js', async (orig) => ({
  ...(await orig<typeof import('../src/bot.js')>()),
  isChatAllowed: (id: string) => id === '4242',
}))

const APP = { Origin: 'capacitor://localhost', 'Content-Type': 'application/json' }
let port = 0
let db: typeof import('../src/db.js')
let server: typeof import('../src/http-server.js')
let review: typeof import('../src/web/review-link.js')

beforeAll(async () => {
  process.env['AGENT_STORE_DIR'] = mkdtempSync(join(tmpdir(), 'web-review-cmd-'))
  db = await import('../src/db.js')
  db.initDatabase()
  review = await import('../src/web/review-link.js')
  server = await import('../src/http-server.js')
  port = await startOnFreePort(server)
})
afterAll(async () => {
  await server.stopHttpServer()
})

const api = (path: string, body: unknown, bearer = '') =>
  fetch(`http://127.0.0.1:${port}/api/web${path}`, {
    method: 'POST',
    headers: { ...APP, ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify(body),
  })

async function signIn(token: string): Promise<string> {
  const r = await api('/session', { token })
  expect(r.status).toBe(200)
  return ((await r.json()) as { token: string }).token
}

describe('a reviewer in the iPhone app', () => {
  it('signs in twice with one link, and is refused every command that hands out access', async () => {
    const { token } = review.createReviewLink('4242', 30)
    await signIn(token)
    const bearer = await signIn(token)
    const made = (await (await api('/conversations', { projectId: '' }, bearer)).json()) as { conversation: { id: string } }
    for (const cmd of ['/app', '/shortcut', '/voice ui', '/authorize add 999', '/secret set OPENAI_API_KEY', '/app signout']) {
      const r = await api(`/conversations/${made.conversation.id}/chat`, { text: cmd }, bearer)
      const text = await r.text()
      expect(text, cmd).toContain(review.REVIEW_REFUSAL)
      expect(text, cmd).not.toContain('token=')
    }
    const n = (t: string) => (db.getDb().prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n
    expect(n('web_link_tokens')).toBe(0)
    expect(n('voice_links')).toBe(0)
    expect(n('shortcut_tokens')).toBe(0)
    expect(review.reviewLinkExpiry('4242')).not.toBeNull()
  })
  it('is only offered the commands it can run', async () => {
    const bearer = await signIn(review.createReviewLink('4242', 30).token)
    const r = await fetch(`http://127.0.0.1:${port}/api/web/commands`, { headers: { ...APP, Authorization: `Bearer ${bearer}` } })
    const names = ((await r.json()) as { commands: { command: string }[] }).commands.map((c) => c.command)
    expect(names).toContain('newchat')
    expect(names).not.toContain('app')
    expect(names).not.toContain('secret')
  })
})

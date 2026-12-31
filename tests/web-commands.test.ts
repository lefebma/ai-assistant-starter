/**
 * Slash commands in the web chat go through the same router as Telegram and
 * Teams (routeText in bot.ts), answer into the conversation, and never reach
 * the agent unless the command itself starts a turn.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { startOnFreePort } from './helpers/free-port.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('../src/config.js', async (orig) => ({
  ...(await orig<typeof import('../src/config.js')>()),
  PRIMARY_CHAT_ID: '4242',
}))

import type { AgentRunOptions, AgentRunResult, AgentRuntime } from '../src/runtime/types.js'

class FakeRuntime implements AgentRuntime {
  readonly id = 'fake'
  calls: AgentRunOptions[] = []
  result: AgentRunResult = { text: 'hello there', newSessionId: 'sess-9' }
  partials: string[] = []
  gate: Promise<void> | null = null
  async run(options: AgentRunOptions): Promise<AgentRunResult> {
    this.calls.push(options)
    for (const p of this.partials) options.onPartial?.(p)
    if (this.gate) {
      await Promise.race([
        this.gate,
        new Promise<void>((r) => options.signal?.addEventListener('abort', () => r(), { once: true })),
      ])
    }
    return this.result
  }
  async runOnce(): Promise<string> { return 'once' }
  steer(): void {}
  getActiveWorkspaces(): ReadonlyMap<string, string> { return new Map() }
}

let port = 0
let sessions: typeof import('../src/web/sessions.js')
let server: typeof import('../src/http-server.js')
let conv: typeof import('../src/web/conversations.js')
let runtimeMod: typeof import('../src/runtime/index.js')
let bot: typeof import('../src/bot.js')
let rt: FakeRuntime
let cookie = ''

beforeAll(async () => {
  process.env['AGENT_STORE_DIR'] = mkdtempSync(join(tmpdir(), 'web-commands-'))
  const db = await import('../src/db.js')
  db.initDatabase()
  sessions = await import('../src/web/sessions.js')
  conv = await import('../src/web/conversations.js')
  runtimeMod = await import('../src/runtime/index.js')
  bot = await import('../src/bot.js')
  server = await import('../src/http-server.js')
  port = await startOnFreePort(server)
  cookie = sessionFor('4242')
})

afterAll(async () => {
  runtimeMod.setAgentRuntime(null)
  await server.stopHttpServer()
})

afterEach(async () => {
  await bot.turnsIdle()
})

const base = () => `http://127.0.0.1:${port}`
function sessionFor(chatId: string): string {
  const { token } = sessions.mintWebLink(chatId)
  return `havn_web=${sessions.exchangeWebLink(token, 'test')!.sessionId}`
}
const H = (c = cookie) => ({ Cookie: c, 'Content-Type': 'application/json' })
const post = (path: string, body: unknown = {}, c = cookie) =>
  fetch(base() + path, { method: 'POST', headers: H(c), body: JSON.stringify(body) })

function useRuntime(): FakeRuntime {
  rt = new FakeRuntime()
  runtimeMod.setAgentRuntime(rt)
  return rt
}

interface Ev { name: string; data: any }
function parseSse(text: string): Ev[] {
  return text
    .split('\n\n')
    .map((b) => b.trim())
    .filter((b) => b.startsWith('event:'))
    .map((b) => {
      const name = /^event: (.*)$/m.exec(b)![1]!
      const data = JSON.parse(/^data: (.*)$/m.exec(b)![1]!)
      return { name, data }
    })
}

async function newConv(): Promise<string> {
  const r = await post('/api/web/conversations', { projectId: '' })
  return ((await r.json()) as any).conversation.id
}
async function chat(id: string, text: string): Promise<Ev[]> {
  const r = await post(`/api/web/conversations/${id}/chat`, { text })
  expect(r.headers.get('content-type')).toContain('text/event-stream')
  return parseSse(await r.text())
}

const replies = (evs: Ev[]) => evs.filter((e) => e.name === 'reply').map((e) => e.data.message)

describe('web chat commands', () => {
  it('answers /chatid from the router, stores both sides, and never calls the agent', async () => {
    const r = useRuntime()
    const id = await newConv()
    const evs = await chat(id, '/chatid')
    expect(replies(evs).map((m) => m.content)).toEqual(['Your chat ID is: 4242'])
    expect(evs.at(-1)).toEqual({ name: 'done', data: { cancelled: false, command: true } })
    expect(r.calls).toHaveLength(0)
    expect(conv.listMessages(id).map((m) => [m.role, m.content])).toEqual([
      ['user', '/chatid'],
      ['assistant', 'Your chat ID is: 4242'],
    ])
    expect(conv.getConversation('4242', id)!.title).toBe('/chatid')
  })

  it('matches the command word without regard to case, like Telegram', async () => {
    const r = useRuntime()
    const id = await newConv()
    const evs = await chat(id, '/HELP')
    expect(replies(evs)[0].content).toContain('- /newchat: Clear the session and start fresh')
    expect(r.calls).toHaveLength(0)
  })

  it('/newchat clears this conversation\'s session and leaves the Telegram session alone', async () => {
    useRuntime()
    const db = await import('../src/db.js')
    db.setSession('4242', 'telegram-sess')
    const id = await newConv()
    await chat(id, 'hi')
    expect(conv.getConversation('4242', id)!.sessionId).toBe('sess-9')
    const evs = await chat(id, '/newchat')
    expect(replies(evs).map((m) => m.content)).toEqual(['Session cleared. Starting fresh.'])
    expect(conv.getConversation('4242', id)!.sessionId).toBeFalsy()
    expect(db.getSession('4242')).toBe('telegram-sess')
    // The next turn starts a new agent session.
    await chat(id, 'again')
    expect(rt.calls.at(-1)!.sessionId).toBeUndefined()
  })

  it('sends an unknown command to the agent, as Telegram does', async () => {
    const r = useRuntime()
    const id = await newConv()
    const evs = await chat(id, '/brainstorm a name')
    expect(r.calls).toHaveLength(1)
    expect(evs.at(-1)!.data.message.content).toBe('hello there')
  })

  it('leaves plain text for the agent', async () => {
    const r = useRuntime()
    const id = await newConv()
    const evs = await chat(id, 'what is on today')
    expect(r.calls).toHaveLength(1)
    expect(replies(evs)).toHaveLength(0)
  })

  it('never stores a message the command deleted (a key sent with /secret)', async () => {
    useRuntime()
    const db = await import('../src/db.js')
    db.addAuthorizedChat('777', 'test', '4242')
    db.setAuthorizedChatLevel('777', 'full')
    const other = sessionFor('777')
    const r = await post('/api/web/conversations', { projectId: '' }, other)
    const id = ((await r.json()) as any).conversation.id
    const res = await post(`/api/web/conversations/${id}/chat`, { text: '/secret set OPENAI_API_KEY sk-not-a-real-key' }, other)
    const evs = parseSse(await res.text())
    expect(evs.map((e) => e.name)).toContain('dropped')
    expect(replies(evs)[0].content).toContain('Only the primary chat can manage secrets.')
    expect(replies(evs)[0].content).not.toContain('could not delete')
    const stored = conv.listMessages(id)
    expect(stored.map((m) => m.role)).toEqual(['assistant'])
    expect(JSON.stringify(stored)).not.toContain('sk-not-a-real-key')
    expect(conv.getConversation('777', id)!.title).toBe('')
  })

  it('/export points at Settings > Export and sends nothing to the agent (card #287)', async () => {
    const r = useRuntime()
    const id = await newConv()
    const evs = await chat(id, '/export')
    expect(replies(evs)[0].content).toMatch(/Settings > Export/)
    expect(r.calls).toHaveLength(0)
    const db = await import('../src/db.js')
    db.addAuthorizedChat('777', 'test', '4242')
    db.setAuthorizedChatLevel('777', 'full')
    const other = sessionFor('777')
    const c = await post('/api/web/conversations', { projectId: '' }, other)
    const oid = ((await c.json()) as any).conversation.id
    const res = await post(`/api/web/conversations/${oid}/chat`, { text: '/export' }, other)
    expect(replies(parseSse(await res.text()))[0].content).toMatch(/only available from the main chat/)
  })

  it('/tips answers in the conversation and its buttons never reach the agent (card #273)', async () => {
    const r = useRuntime()
    const { loadState } = await import('../src/tips/state.js')
    const id = await newConv()
    const card = replies(await chat(id, '/tips'))[0]
    expect(card.content).toMatch(/^Tip: /)
    expect(card.buttons).toEqual(['Got it', 'Not for me'])
    const shown = loadState().current!.ids[0]!
    const done = await chat(id, '[button_click]: Not for me')
    expect(replies(done)[0].content).toContain('will not suggest')
    expect(loadState().tips[shown]?.status).toBe('dismissed')
    expect(r.calls).toHaveLength(0)
  })

  it('runs the support flow: description, then a click on the draft\'s buttons', async () => {
    const r = useRuntime()
    const id = await newConv()
    const ask = await chat(id, '/support')
    expect(replies(ask)[0].content).toContain("What's going wrong?")
    const draft = await chat(id, 'the morning briefing never arrives')
    const card = replies(draft)[0]
    expect(card.content).toContain('the morning briefing never arrives')
    expect(card.buttons).toEqual(['Send', 'Edit', 'Discard'])
    const done = await chat(id, '[button_click]: Discard')
    expect(replies(done).map((m) => m.content)).toEqual(['Support request discarded. Nothing was sent.'])
    expect(r.calls).toHaveLength(0)
    // The card takes one answer.
    const again = await post(`/api/web/conversations/${id}/chat`, { text: '[button_click]: Send' })
    expect(again.status).toBe(409)
  })

  it('keeps the stream open for a turn the command starts (/audit) and shows its answer', async () => {
    const r = useRuntime()
    r.result = { text: 'Your month in review.', newSessionId: 'audit-sess' }
    const id = await newConv()
    const evs = await chat(id, '/audit')
    expect(r.calls).toHaveLength(1)
    expect(replies(evs).map((m) => m.content)).toContain('Your month in review.')
    expect(evs.at(-1)!.data.command).toBe(true)
    expect(conv.listMessages(id).at(-1)!.content).toBe('Your month in review.')
    // It ran as a web turn: this conversation's session, not the Telegram chat's.
    const db = await import('../src/db.js')
    expect(conv.getConversation('4242', id)!.sessionId).toBe('audit-sess')
    expect(db.getSession('4242')).not.toBe('audit-sess')
  })

  it('sends a click to the agent even while a support description is awaited', async () => {
    const r = useRuntime()
    r.result = { text: 'Pick one [[buttons: Yes | No]]', newSessionId: 's' }
    const a = await newConv()
    await chat(a, 'ask me something')
    const b = await newConv()
    await chat(b, '/support')
    const evs = await chat(a, '[button_click]: Yes')
    expect(r.calls).toHaveLength(2)
    expect(evs.at(-1)!.name).toBe('done')
    expect(evs.at(-1)!.data.command).toBeUndefined()
    // The support flow is still waiting for its description.
    const draft = await chat(b, 'the briefing is late')
    expect(replies(draft)[0].buttons).toEqual(['Send', 'Edit', 'Discard'])
    await chat(b, '[button_click]: Discard')
  })

  it('resolves a support draft only from its own card', async () => {
    const r = useRuntime()
    const a = await newConv()
    await chat(a, '/support the inbox sweep stopped')
    r.result = { text: 'Ready to email Gus? [[buttons: Send | Discard]]', newSessionId: 's' }
    const b = await newConv()
    await chat(b, 'draft a note to Gus')
    const calls = r.calls.length
    const evs = await chat(b, '[button_click]: Send')
    // The agent got the click; the support draft did not go anywhere.
    expect(r.calls).toHaveLength(calls + 1)
    expect(replies(evs)).toHaveLength(0)
    const done = await chat(a, '[button_click]: Discard')
    expect(replies(done).map((m) => m.content)).toEqual(['Support request discarded. Nothing was sent.'])
  })

  it('runs the /request flow: ask, draft card, and a click on that card only', async () => {
    const r = useRuntime()
    const id = await newConv()
    const ask = await chat(id, '/request')
    expect(replies(ask)[0].content).toContain('What would you like your assistant to do')
    const draft = await chat(id, 'a weekly mileage log')
    const card = replies(draft)[0]
    // The fake runtime's tidy answer has no What line, so the words go as written.
    expect(card.content).toContain('What: a weekly mileage log')
    expect(card.buttons).toEqual(['Send', 'Edit', 'Cancel'])
    // Send on another card goes to the agent, not to the request.
    r.result = { text: 'Ready to email Gus? [[buttons: Send | Cancel]]', newSessionId: 's' }
    const other = await newConv()
    await chat(other, 'draft a note to Gus')
    const calls = r.calls.length
    await chat(other, '[button_click]: Send')
    expect(r.calls).toHaveLength(calls + 1)
    const done = await chat(id, '[button_click]: Cancel')
    expect(replies(done).map((m) => m.content)).toEqual(['Cancelled. Nothing was sent.'])
  })

  it('serves the command menu Telegram shows', async () => {
    const res = await fetch(`${base()}/api/web/commands`, { headers: H() })
    expect(res.status).toBe(200)
    const body = (await res.json()) as any
    expect(body.commands).toEqual(bot.COMMAND_MENU)
    expect(body.commands.map((c: any) => c.command)).toEqual(expect.arrayContaining(['newchat', 'cancel', 'schedule', 'help']))
  })

  it('/model shows the choices as buttons and a click sets this conversation\'s model (card #270)', async () => {
    const r = useRuntime()
    const id = await newConv()
    const menu = await chat(id, '/model')
    const card = replies(menu)[0]
    expect(card.content).toContain('Pick a model for this chat')
    expect(card.buttons).toEqual(expect.arrayContaining(['Claude Haiku', 'Claude Sonnet', 'Claude Opus']))
    const done = await chat(id, '[button_click]: Claude Opus')
    expect(replies(done).map((m) => m.content)).toEqual(['Switched to Claude Opus.'])
    expect(done.at(-1)).toEqual({ name: 'done', data: { cancelled: false, command: true, model: 'opus' } })
    expect(conv.getConversation('4242', id)!.model).toBe('opus')
    expect(r.calls).toHaveLength(0)
    // The next turn runs on it.
    await chat(id, 'hello')
    expect(r.calls.at(-1)!.model).toBe('opus')
  })

  it('/effort shows the levels and a click sets this conversation\'s effort (card #272)', async () => {
    const r = useRuntime()
    const id = await newConv()
    const menu = await chat(id, '/effort')
    expect(replies(menu)[0].buttons).toEqual(expect.arrayContaining(['High effort', 'Default effort']))
    const done = await chat(id, '[button_click]: High effort')
    expect(replies(done).map((m) => m.content)).toEqual(['Effort set to High.'])
    expect(done.at(-1)).toEqual({ name: 'done', data: { cancelled: false, command: true, effort: 'high' } })
    expect(conv.getConversation('4242', id)!.effort).toBe('high')
    const typed = await chat(id, '/effort low')
    expect(replies(typed)[0].content).toBe('Effort set to Low.')
    expect(conv.getConversation('4242', id)!.effort).toBe('low')
    expect(r.calls).toHaveLength(0)
  })

  it('the picker\'s model list carries each model\'s effort levels', async () => {
    const res = await fetch(`${base()}/api/web/models`, { headers: H() })
    const body = (await res.json()) as any
    for (const m of body.models) expect(Array.isArray(m.efforts)).toBe(true)
  })

  it('the picker\'s model list names the default model and each model\'s default effort (ADO #232)', async () => {
    const res = await fetch(`${base()}/api/web/models`, { headers: H() })
    const body = (await res.json()) as any
    expect(body.default).toEqual({ ref: 'sonnet', name: 'Claude Sonnet' })
    for (const m of body.models) {
      expect('defaultEffort' in m).toBe(true)
      expect(m.defaultEffort === null || m.efforts.includes(m.defaultEffort)).toBe(true)
    }
  })

  it('/model <name> switches by name, and an unknown name changes nothing', async () => {
    useRuntime()
    const id = await newConv()
    const ok = await chat(id, '/model haiku')
    expect(replies(ok)[0].content).toBe('Switched to Claude Haiku.')
    expect(conv.getConversation('4242', id)!.model).toBe('haiku')
    const bad = await chat(id, '/model llama-9')
    expect(replies(bad)[0].content).toContain('No model matches "llama-9"')
    expect(conv.getConversation('4242', id)!.model).toBe('haiku')
  })

  it('serves the picker the same list and refuses a model it does not offer', async () => {
    const res = await fetch(`${base()}/api/web/models`, { headers: H() })
    const body = (await res.json()) as any
    expect(body.models.map((m: any) => m.ref)).toEqual(['', 'haiku', 'sonnet', 'opus'])
    const id = await newConv()
    expect((await post(`/api/web/conversations/${id}`, { model: 'openai:gpt-5.5' })).status).toBe(400)
    expect((await post(`/api/web/conversations/${id}`, { model: 'opus' })).status).toBe(200)
  })

  it('a picker switch to another company\'s model starts the conversation fresh', async () => {
    const saved = process.env['OPENAI_API_KEY']
    process.env['OPENAI_API_KEY'] = 'sk-test'
    const { writeFileSync } = await import('node:fs')
    writeFileSync(
      join(process.env['AGENT_STORE_DIR']!, 'model-catalog.json'),
      JSON.stringify({ fetchedAt: { openai: Date.now() }, models: { openai: [{ id: 'gpt-5.5' }] } })
    )
    try {
      const id = await newConv()
      conv.updateConversation('4242', id, { sessionId: 'claude-sess' })
      expect((await post(`/api/web/conversations/${id}`, { model: 'opus' })).status).toBe(200)
      expect(conv.getConversation('4242', id)!.sessionId).toBe('claude-sess')
      expect((await post(`/api/web/conversations/${id}`, { model: 'openai:gpt-5.5' })).status).toBe(200)
      expect(conv.getConversation('4242', id)!.sessionId).toBe('')
    } finally {
      if (saved === undefined) delete process.env['OPENAI_API_KEY']
      else process.env['OPENAI_API_KEY'] = saved
    }
  })

  it('refuses the command menu without a web session', async () => {
    const res = await fetch(`${base()}/api/web/commands`)
    expect(res.status).toBe(401)
  })
})

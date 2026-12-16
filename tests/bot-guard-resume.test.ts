/**
 * /guard resume through the bot (card #318): owner chat only, lists before it
 * resumes, names the chat, and lifts the hold in the shared guard.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.hoisted(() => {
  const store = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'bot-guard-resume-'))
  process.env['AGENT_STORE_DIR'] = store
  process.env['AUDIT_DIR'] = 'off'
})

vi.mock('../src/config.js', async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  PRIMARY_CHAT_ID: 'owner',
}))

import { createBot, turnsIdle } from '../src/bot.js'
import { initDatabase, setSession, addAuthorizedChat, setAuthorizedChatLevel, setAuthorizedChatLevel } from '../src/db.js'
import { getToolGuard } from '../src/assurance/tool-guard.js'
import { STORE_DIR } from '../src/config.js'

function harness() {
  const sent: string[] = []
  let handler: (m: unknown) => Promise<void> = async () => {}
  const adapter = {
    supportsEdit: false, supportsButtons: true, maxMessageLength: 4096,
    onMessage: (fn: typeof handler) => { handler = fn },
    formatText: (s: string) => s, splitMessage: (s: string) => [s],
    sendMessage: async (_c: string, t: string) => { sent.push(t); return String(sent.length) },
    editMessage: async () => {}, deleteMessage: async () => true, sendTyping: async () => {},
    clearButtons: async () => {}, sendFile: async () => {},
  }
  createBot(adapter as never)
  return {
    sent,
    send: async (text: string, chatId = 'owner') => {
      await handler({ chatId, type: 'text', text, isPrivate: true })
      await turnsIdle()
    },
  }
}

describe('/guard resume', () => {
  beforeEach(() => initDatabase())

  it('lists a stopped chat by name, then resumes it by id', async () => {
    addAuthorizedChat('c2', 'Front desk', 'owner')
    setAuthorizedChatLevel('c2', 'full')
    setSession('c2', 'feedbeef-0000-1111')
    const g = getToolGuard('enforce', STORE_DIR)
    for (let i = 0; i < 5; i++) g.check({ session: 'feedbeef-0000-1111', tool: 'Bash', input: { command: 'cat .env' } })
    expect(g.check({ session: 'feedbeef-0000-1111', tool: 'Bash', input: { command: 'ls' } }).allow).toBe(false)

    const { send, sent } = harness()
    await send('/guard resume')
    expect(sent.at(-1)).toContain('feedbeef')
    expect(sent.at(-1)).toContain('chat Front desk')
    expect(sent.at(-1)).toContain('stopped')
    expect(g.check({ session: 'feedbeef-0000-1111', tool: 'Bash', input: { command: 'ls' } }).allow).toBe(false)

    await send('/guard resume feedbeef')
    expect(sent.at(-1)).toMatch(/Resumed chat Front desk/)
    expect(g.check({ session: 'feedbeef-0000-1111', tool: 'Bash', input: { command: 'ls' } }).allow).toBe(true)
  })

  it('is refused outside the owner chat', async () => {
    addAuthorizedChat('c3', 'Other', 'owner')
    setAuthorizedChatLevel('c3', 'full')
    const { send, sent } = harness()
    await send('/guard resume all', 'c3')
    expect(sent.at(-1)).toMatch(/only available in the owner's chat/)
  })
})

/**
 * ADO #164. The Claude CLI expands an @path in the prompt into that file's
 * contents before the model runs, whatever tools are allowed. Options passed to
 * a mocked SDK cannot show that, so these tests run the real bundled CLI
 * against a local stub, with a throwaway home folder, and read what it sends.
 * Nothing leaves the machine and no real credential is used.
 */
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { ClaudeAgentRuntime } from '../src/runtime/claude.js'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'havn-outside-text-')))
const home = join(root, 'home')
const cwd = join(root, 'proj')
const file = join(cwd, 'private-note.txt')
const prompt = `Sort this email: see @${file} and @private-note.txt`
const KEYS = ['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_DISABLE_AUTO_MEMORY', 'CLAUDE_CODE_DISABLE_ATTACHMENTS']
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
let server: Server
let sent = ''

beforeAll(async () => {
  const memory = join(home, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), 'memory')
  mkdirSync(memory, { recursive: true })
  mkdirSync(cwd, { recursive: true })
  writeFileSync(file, 'CANARY-FILE')
  writeFileSync(join(memory, 'MEMORY.md'), 'CANARY-MEMORY')
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (d) => { body += d })
    req.on('end', () => {
      if (req.url?.includes('/messages')) sent += body
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'stub' } }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  for (const k of KEYS) delete process.env[k]
  process.env.HOME = home
  process.env.USERPROFILE = home
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'stub-token'
})
afterAll(() => {
  for (const k of KEYS) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k])
  server.closeAllConnections()
  server.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

it('the probe sees the leak when nothing stops it', async () => {
  sent = ''
  try {
    for await (const e of query({ prompt, options: { model: 'haiku', cwd, tools: [], settingSources: [], persistSession: false, maxTurns: 1, env: { ...process.env } } })) if (e.type === 'result') break
  } catch { /* the stub refuses the request */ }
  expect(sent).toContain('CANARY-FILE')
  expect(sent).toContain('CANARY-MEMORY')
}, 60_000)

it('an isolated turn sends neither the file nor the memory', async () => {
  sent = ''
  await new ClaudeAgentRuntime().run({ message: prompt, isolated: true, workingDirectory: cwd }).catch(() => {})
  expect(sent).toContain('Sort this email')
  expect(sent).not.toContain('CANARY-FILE')
  expect(sent).not.toContain('CANARY-MEMORY')
}, 60_000)

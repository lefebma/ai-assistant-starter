/**
 * tests/claude-runtime-missing-session.test.ts
 *
 * v1.92.1: Claude Code keeps a session under the folder of the working
 * directory, so a box whose tree moved (or a session folder that went away)
 * has a stored session id the CLI cannot find. The turn then fails with "No
 * conversation found with session ID". The runtime starts a fresh session
 * once, says so in one log line, and hands the reply back; any other error
 * is not retried that way. query() is mocked, as in the other runtime tests.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { mockQuery, mockReadEnvFile, mockGetSecret } = vi.hoisted(() => ({
  mockQuery: vi.fn(),
  mockReadEnvFile: vi.fn((): Record<string, string> => ({})),
  mockGetSecret: vi.fn((_name: string): string | undefined => undefined),
}))

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: mockQuery }))
vi.mock('../src/env.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/env.js')>()), readEnvFile: mockReadEnvFile }))
vi.mock('../src/vault/index.js', () => ({ getSecret: mockGetSecret }))

const STORE = mkdtempSync(join(tmpdir(), 'missing-session-'))
process.env['AGENT_STORE_DIR'] = STORE

import { ClaudeAgentRuntime } from '../src/runtime/claude.js'
import { isMissingSession, sessionToStore } from '../src/runtime/missing-session.js'
import { logger } from '../src/logger.js'

const NOT_FOUND = (id: string) => new Error(`Claude Code returned an error result: No conversation found with session ID: ${id}`)

function fakeConversation(result: string, sessionId = 'sess-fresh') {
  return (async function* () {
    yield { type: 'system', subtype: 'init', session_id: sessionId }
    yield { type: 'result', subtype: 'success', result }
  })()
}

/** The CLI as it fails a resume: an error result, then the SDK throws its text. */
function missing(id: string) {
  return (async function* () {
    yield { type: 'result', subtype: 'error_during_execution', is_error: true, errors: [`No conversation found with session ID: ${id}`] }
    throw NOT_FOUND(id)
  })()
}

const optsOf = (n: number) => (mockQuery.mock.calls[n][0] as { options: Record<string, unknown> }).options

describe('a resumed turn whose session Claude Code cannot find', () => {
  beforeEach(() => {
    mockQuery.mockReset()
    mockReadEnvFile.mockReturnValue({})
    mockGetSecret.mockReturnValue(undefined)
    vi.restoreAllMocks()
  })

  it('starts a fresh session once, without resume, and the user gets the reply', async () => {
    const warn = vi.spyOn(logger, 'warn')
    mockQuery.mockReturnValueOnce(missing('sess-stale')).mockReturnValueOnce(fakeConversation('hello again'))
    const result = await new ClaudeAgentRuntime().run({ message: 'hi', sessionId: 'sess-stale', workingDirectory: '/tmp' })

    expect(mockQuery).toHaveBeenCalledTimes(2)
    expect(optsOf(0).resume).toBe('sess-stale')
    expect(optsOf(1).resume).toBeUndefined()
    expect(result.text).toBe('hello again')
    expect(result.newSessionId).toBe('sess-fresh')
    expect(result.sessionLost).toBe(true)
    // One plain line, no error text for the user.
    const lines = warn.mock.calls.filter((c) => String(c.at(-1)).includes('fresh session'))
    expect(lines).toHaveLength(1)
    expect(result.text).not.toMatch(/No conversation found/)
  })

  it('tries the fresh session only once', async () => {
    mockQuery.mockReturnValueOnce(missing('sess-stale')).mockReturnValueOnce(missing('sess-other')).mockReturnValueOnce(fakeConversation('never'))
    const result = await new ClaudeAgentRuntime().run({ message: 'hi', sessionId: 'sess-stale', workingDirectory: '/tmp' })
    expect(mockQuery).toHaveBeenCalledTimes(2)
    expect(result.sessionLost).toBe(true)
    expect(result.newSessionId).toBeUndefined()
  })

  it('does not retry any other error, or a turn that resumed nothing, or a cancelled one', async () => {
    mockQuery.mockReturnValueOnce((async function* () { throw new Error('Claude Code process exited with code 1') })()).mockReturnValueOnce(fakeConversation('never'))
    const other = await new ClaudeAgentRuntime().run({ message: 'hi', sessionId: 'sess-a', workingDirectory: '/tmp' })
    expect(mockQuery).toHaveBeenCalledTimes(1)
    expect(other.text).toMatch(/Ran into an error/)
    expect(other.sessionLost).toBeUndefined()

    mockQuery.mockReset()
    mockQuery.mockReturnValueOnce(missing('x')).mockReturnValueOnce(fakeConversation('never'))
    const noResume = await new ClaudeAgentRuntime().run({ message: 'hi', workingDirectory: '/tmp' })
    expect(mockQuery).toHaveBeenCalledTimes(1)
    expect(noResume.sessionLost).toBeUndefined()

    mockQuery.mockReset()
    const ac = new AbortController()
    mockQuery.mockImplementationOnce(() => { ac.abort(); return missing('sess-a') }).mockReturnValueOnce(fakeConversation('never'))
    const cancelled = await new ClaudeAgentRuntime().run({ message: 'hi', sessionId: 'sess-a', workingDirectory: '/tmp', signal: ac.signal })
    expect(mockQuery).toHaveBeenCalledTimes(1)
    expect(cancelled.text).toBeNull()
  })

  it('what the caller stores: the new id, nothing to drop the stale one, or leave it', () => {
    expect(sessionToStore({ newSessionId: 'n', sessionLost: true })).toBe('n')
    expect(sessionToStore({ sessionLost: true })).toBeNull()
    expect(sessionToStore({ newSessionId: 'n' })).toBe('n')
    expect(sessionToStore({})).toBeUndefined()
    expect(isMissingSession(NOT_FOUND('a'), 'a')).toBe(true)
    expect(isMissingSession('No conversation found with session ID: a', 'a')).toBe(true)
    expect(isMissingSession(new Error('session expired'), 'a')).toBe(false)
    // Only the CLI's exact form, naming the session we asked to resume.
    expect(isMissingSession(NOT_FOUND('b'), 'a')).toBe(false)
    expect(isMissingSession(NOT_FOUND('ab'), 'a')).toBe(false)
    expect(isMissingSession('tool said: No conversation found with session ID: a, then more', 'a')).toBe(false)
    expect(isMissingSession(NOT_FOUND('a'), undefined)).toBe(false)
  })

  it('retries only when the failed attempt ran nothing and the error names our session', async () => {
    // A tool ran before the error.
    mockQuery.mockReturnValueOnce((async function* () {
      yield { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }] } }
      throw NOT_FOUND('sess-stale')
    })()).mockReturnValueOnce(fakeConversation('never'))
    const tool = await new ClaudeAgentRuntime().run({ message: 'hi', sessionId: 'sess-stale', workingDirectory: '/tmp' })
    expect(mockQuery).toHaveBeenCalledTimes(1)
    expect(tool.sessionLost).toBeUndefined()

    // The session started (an init event) before the error.
    mockQuery.mockReset()
    mockQuery.mockReturnValueOnce((async function* () {
      yield { type: 'system', subtype: 'init', session_id: 'sess-stale' }
      throw NOT_FOUND('sess-stale')
    })()).mockReturnValueOnce(fakeConversation('never'))
    const started = await new ClaudeAgentRuntime().run({ message: 'hi', sessionId: 'sess-stale', workingDirectory: '/tmp' })
    expect(mockQuery).toHaveBeenCalledTimes(1)
    expect(started.sessionLost).toBeUndefined()

    // The error names another session.
    mockQuery.mockReset()
    mockQuery.mockReturnValueOnce(missing('sess-other')).mockReturnValueOnce(fakeConversation('never'))
    const other = await new ClaudeAgentRuntime().run({ message: 'hi', sessionId: 'sess-stale', workingDirectory: '/tmp' })
    expect(mockQuery).toHaveBeenCalledTimes(1)
    expect(other.sessionLost).toBeUndefined()
  })
})

describe('the retry of a private turn goes through the relay', () => {
  let upstream: Server
  let upstreamUrl = ''
  let db: typeof import('../src/db.js')
  let privacy: typeof import('../src/privacy/index.js')
  let proxy: typeof import('../src/privacy/proxy.js')
  const oldBase = process.env.ANTHROPIC_BASE_URL
  const oldConfig = process.env.CLAUDE_CONFIG_DIR

  beforeAll(async () => {
    db = await import('../src/db.js')
    db.initDatabase()
    privacy = await import('../src/privacy/index.js')
    proxy = await import('../src/privacy/proxy.js')
    upstream = createServer((req, res) => {
      req.resume()
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{"content":[]}')
      })
    })
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()))
    upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`
    process.env.ANTHROPIC_BASE_URL = upstreamUrl
    // No Claude Code settings file here that could route around the relay.
    process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'missing-session-cfg-'))
  })
  afterAll(async () => {
    await proxy.stopPrivacyProxy()
    await new Promise<void>((r) => upstream.close(() => r()))
    if (oldBase === undefined) delete process.env.ANTHROPIC_BASE_URL
    else process.env.ANTHROPIC_BASE_URL = oldBase
    if (oldConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = oldConfig
  })

  it('the fresh attempt gets its own relay route, and the failed one does not raise the no-request alarm', async () => {
    mockQuery.mockReset()
    const error = vi.spyOn(logger, 'error')
    const bases: string[] = []
    mockQuery
      .mockImplementationOnce((args: { options: { env?: Record<string, string> } }) => {
        bases.push(String(args.options.env?.ANTHROPIC_BASE_URL))
        return missing('sess-stale')
      })
      .mockImplementationOnce((args: { options: { env?: Record<string, string> } }) => {
        const base = String(args.options.env?.ANTHROPIC_BASE_URL)
        bases.push(base)
        return (async function* () {
          yield { type: 'system', subtype: 'init', session_id: 'sess-fresh' }
          // The CLI's one request, through the relay.
          await fetch(`${base}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'x', messages: [{ role: 'user', content: 'hi' }] }) })
          yield { type: 'result', subtype: 'success', result: 'private hello' }
        })()
      })
    const dir = mkdtempSync(join(tmpdir(), 'missing-session-cwd-'))
    const result = await privacy.withPrivacy(true, () => new ClaudeAgentRuntime().run({ message: 'hi', sessionId: 'sess-stale', workingDirectory: dir }))

    expect(result.text).toBe('private hello')
    expect(bases).toHaveLength(2)
    for (const b of bases) expect(b).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/p\//)
    expect(bases[0]).not.toBe(bases[1])
    expect(error.mock.calls.some((c) => String(c.at(-1)).includes('without one request'))).toBe(false)
  })
})

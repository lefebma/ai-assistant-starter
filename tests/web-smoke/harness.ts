/**
 * Harness for the web app real-user smoke suite.
 *
 * Boots the real web layer (src/web, the real public/app page) in this process
 * on a random free loopback port, over a temp store and a temp file root, with
 * a stub model. Nothing here reads a real .env, store, vault or port.
 */
import { createServer, type Server } from 'node:http'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentRunOptions, AgentRunResult, AgentRuntime } from '../../src/runtime/types.js'

export const PRIMARY = '4242'

/** Deterministic stand-in for the model: no network, no cost. */
export class StubRuntime implements AgentRuntime {
  readonly id = 'smoke-stub'
  calls: AgentRunOptions[] = []
  private gates: Array<() => void> = []

  /** Release every reply currently held by a HOLD message. */
  releaseAll(): void {
    const g = this.gates
    this.gates = []
    for (const r of g) r()
  }
  get held(): number {
    return this.gates.length
  }
  async run(options: AgentRunOptions): Promise<AgentRunResult> {
    this.calls.push(options)
    const tag = /(smoke-[a-z0-9-]+)/.exec(options.message)?.[1] ?? 'plain'
    options.onPartial?.('Stub reply (thinking) for ' + tag)
    if (/\bHOLD\b/.test(options.message)) {
      await new Promise<void>((resolve) => {
        const gate = () => resolve()
        this.gates.push(gate)
        options.signal?.addEventListener(
          'abort',
          () => {
            this.gates = this.gates.filter((g) => g !== gate)
            resolve()
          },
          { once: true }
        )
      })
      if (options.signal?.aborted) return { text: null }
    }
    return { text: 'Stub reply for ' + tag, newSessionId: 'stub-session-' + this.calls.length }
  }
  async runOnce(): Promise<string> {
    return 'stub'
  }
  steer(): void {}
  getActiveWorkspaces(): ReadonlyMap<string, string> {
    return new Map()
  }
}

export interface SmokeServer {
  base: string
  port: number
  root: string
  runtime: StubRuntime
  /** A fresh one-time sign-in link, minted the way `/app` mints it. */
  signInLink(chatId?: string): string
  close(): Promise<void>
}

/** Call before importing anything from src/: points the store at a temp dir. */
export function prepareEnv(): string {
  const store = mkdtempSync(join(tmpdir(), 'web-fixture-store-'))
  process.env['AGENT_STORE_DIR'] = store
  return store
}

export async function startSmokeServer(store: string): Promise<SmokeServer> {
  const db = await import('../../src/db.js')
  db.initDatabase()
  await import('../../src/web/index.js')
  const { handleWebRequest, webPathFor } = await import('../../src/web/http.js')
  const sessions = await import('../../src/web/sessions.js')
  const files = await import('../../src/web/files.js')
  const { setAgentRuntime } = await import('../../src/runtime/index.js')

  // A fixture file root: the files panel shows this, never the checkout.
  const root = mkdtempSync(join(tmpdir(), 'web-fixture-root-'))
  mkdirSync(join(root, 'notes'), { recursive: true })
  writeFileSync(join(root, 'hello.md'), '# Hello from the fixture\n\nSmoke test file.\n')
  writeFileSync(join(root, 'notes', 'todo.txt'), 'buy milk\n')
  // File viewer fixtures (card #285): a 1x1 PNG, a one-page PDF, an unknown type, text over the 1 MB inline cap.
  writeFileSync(join(root, 'pic.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
  writeFileSync(join(root, 'doc.pdf'), '%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n')
  writeFileSync(join(root, 'blob.bin'), Buffer.from([1, 2, 3, 4]))
  writeFileSync(join(root, 'huge.txt'), 'x'.repeat(1024 * 1024 + 10))
  mkdirSync(join(root, 'workspace', 'uploads'), { recursive: true })
  files.setFileRootsForTest({ root, uploadsDir: join(root, 'workspace', 'uploads') })

  const runtime = new StubRuntime()
  setAgentRuntime(runtime)

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`)
    if (webPathFor(req.url, url.pathname) === null) {
      res.writeHead(404)
      res.end()
      return
    }
    void handleWebRequest(req, res, url).catch(() => {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve()) // port 0: the OS picks a free one
  })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('no port')
  const port = addr.port
  const base = `http://127.0.0.1:${port}`

  return {
    base,
    port,
    root,
    runtime,
    signInLink(chatId = PRIMARY) {
      return `${base}/app#token=${encodeURIComponent(sessions.mintWebLink(chatId).token)}`
    },
    async close() {
      runtime.releaseAll()
      await new Promise<void>((r) => server.close(() => r()))
      const { turnsIdle } = await import('../../src/bot.js')
      await turnsIdle()
      setAgentRuntime(null)
      files.setFileRootsForTest(null)
      rmSync(root, { recursive: true, force: true })
      rmSync(store, { recursive: true, force: true })
    },
  }
}

/**
 * Locator assertions that poll. Playwright's own `expect` lives in
 * @playwright/test, which this repo does not depend on (a new dependency is
 * security-sensitive), so these few matchers cover what the suite needs.
 */
import type { Locator } from 'playwright'

const TIMEOUT = 10_000
const STEP = 50

async function poll(what: string, check: () => Promise<boolean>): Promise<void> {
  const end = Date.now() + TIMEOUT
  let last: unknown
  for (;;) {
    try {
      if (await check()) return
    } catch (err) {
      last = err
    }
    if (Date.now() > end) throw new Error(`timed out after ${TIMEOUT}ms waiting for ${what}${last ? ' (' + String(last) + ')' : ''}`)
    await new Promise((r) => setTimeout(r, STEP))
  }
}

const matches = (text: string, want: string | RegExp) => (typeof want === 'string' ? text.includes(want) : want.test(text))
const allText = async (l: Locator) => (await l.allTextContents()).join('\n')

export function expectLoc(l: Locator) {
  return {
    toBeVisible: () => poll(`${l} visible`, () => l.first().isVisible()),
    toBeHidden: () => poll(`${l} hidden`, async () => !(await l.first().isVisible())),
    toHaveValue: (want: string) => poll(`${l} to have value ${want}`, async () => (await l.inputValue()) === want),
    toBeChecked: () => poll(`${l} checked`, () => l.isChecked()),
    toHaveCount: (n: number) => poll(`${l} count ${n}`, async () => (await l.count()) === n),
    toContainText: (want: string | RegExp) => poll(`${l} to contain ${want}`, async () => matches(await allText(l), want)),
    toHaveText: (want: string | RegExp) =>
      poll(`${l} to have text ${want}`, async () => {
        const t = (await allText(l)).trim()
        return typeof want === 'string' ? t === want : want.test(t)
      }),
    not: {
      toBeChecked: () => poll(`${l} not checked`, async () => !(await l.isChecked())),
      toHaveText: (want: string) => poll(`${l} not text ${want}`, async () => (await allText(l)).trim() !== want),
      // Holds for a short settle window rather than passing on the first look.
      toContainText: async (want: string | RegExp) => {
        await new Promise((r) => setTimeout(r, 400))
        if (matches(await allText(l), want)) throw new Error(`${l} unexpectedly contains ${want}`)
      },
    },
  }
}

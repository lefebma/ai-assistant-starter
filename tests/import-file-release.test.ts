/**
 * Card #311: on Windows a temp upload cannot be deleted while a handle is open,
 * so the zip reader must release its file before the parse answers, and the
 * delete must retry a briefly locked file.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'

vi.hoisted(() => {
  process.env.AGENT_STORE_DIR = `${process.env.AGENT_STORE_DIR ?? '/tmp/assistant-vitest-store'}-import-release-${process.pid}`
})

const opened: Array<{ closed: boolean }> = []
vi.mock('yauzl', async (orig) => {
  const actual = await orig<typeof import('yauzl')>()
  const open = ((path: string, opts: unknown, cb: (e: Error | null, z?: import('yauzl').ZipFile) => void) =>
    (actual.default.open as (...a: unknown[]) => void)(path, opts, (err: Error | null, zip?: import('yauzl').ZipFile) => {
      if (zip) {
        const rec = { closed: false }
        opened.push(rec)
        zip.once('close', () => { rec.closed = true })
      }
      cb(err, zip)
    })) as unknown as typeof actual.default.open
  return { ...actual, default: { ...actual.default, open } }
})

const rmCalls: Array<{ path: string; opts: Record<string, unknown> | undefined }> = []
vi.mock('node:fs', async (orig) => {
  const actual = await orig<typeof import('node:fs')>()
  return {
    ...actual,
    rmSync: ((path: string, opts?: Record<string, unknown>) => {
      rmCalls.push({ path: String(path), opts })
      return actual.rmSync(path, opts as never)
    }) as typeof actual.rmSync,
  }
})

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseClaudeExport } from '../src/projects/claude-export.js'
import { sweepImportTmp, IMPORT_TMP_DIR } from '../src/projects/import.js'
import { buildZip } from './zip-fixture.js'

let tmp = ''
beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), 'import-release-')) })
afterAll(() => { rmSync(tmp, { recursive: true, force: true }) })

const proj = (id: string) => JSON.stringify({ uuid: id, name: id, description: '', prompt_template: '', docs: [] })

describe('zip file release', () => {
  it('has closed the zip file by the time a good parse answers', async () => {
    const path = join(tmp, 'ok.zip')
    writeFileSync(path, buildZip([{ name: 'projects/a.json', data: proj('a') }]))
    opened.length = 0
    const r = await parseClaudeExport(path)
    expect(r.ok).toBe(true)
    expect(opened).toHaveLength(1)
    expect(opened[0]!.closed).toBe(true)
  })

  it('has closed the zip file by the time a refused parse answers', async () => {
    const path = join(tmp, 'none.zip')
    writeFileSync(path, buildZip([{ name: 'other/a.json', data: proj('a') }]))
    opened.length = 0
    const r = await parseClaudeExport(path)
    expect(r.ok).toBe(false)
    expect(opened).toHaveLength(1)
    expect(opened[0]!.closed).toBe(true)
  })
})

describe('temp file delete', () => {
  it('asks the OS to retry a locked file', async () => {
    const { mkdirSync, utimesSync } = await import('node:fs')
    mkdirSync(IMPORT_TMP_DIR, { recursive: true })
    const old = join(IMPORT_TMP_DIR, 'upload-old.zip')
    writeFileSync(old, 'x')
    utimesSync(old, new Date(0), new Date(0))
    rmCalls.length = 0
    sweepImportTmp()
    const call = rmCalls.find((c) => c.path === old)
    expect(call).toBeDefined()
    expect(call!.opts?.maxRetries).toBeGreaterThanOrEqual(3)
    expect(call!.opts?.retryDelay).toBeGreaterThan(0)
  })
})

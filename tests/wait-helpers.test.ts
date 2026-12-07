import { describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readPidWhenWritten, waitUntilGone } from './helpers/wait.js'

// Card #311: tests read a pid file as soon as it existed, but the shell creates
// the file before it writes the pid, so a loaded machine read an empty file.
describe('wait helpers', () => {
  it('readPidWhenWritten waits past an empty file for the pid', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'wait-')), 'pid')
    writeFileSync(file, '')
    setTimeout(() => writeFileSync(file, '4242\n'), 150)
    expect(await readPidWhenWritten(file)).toBe(4242)
  })

  it('waitUntilGone waits for a process that dies late', async () => {
    const { spawn } = await import('node:child_process')
    const child = spawn('sleep', ['0.4'])
    expect(child.pid).toBeGreaterThan(0)
    // `sleep` is reaped by node on exit, so the pid disappears after ~400ms.
    const t0 = Date.now()
    await waitUntilGone(child.pid!)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(300)
  })
})

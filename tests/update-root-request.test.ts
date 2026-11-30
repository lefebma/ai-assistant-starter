import { describe, it, expect } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  requestRootUpdate, readRootUpdateStatus, rootUpdateNotice, planUpdateCommand, watchRootUpdate, UPDATE_TIMEOUT_NOTICE, STALE_RUNNING_MS,
  type RootUpdateStatus,
} from '../src/update/root-request.js'
import { rememberRestartNotice, pendingRestartNotice } from '../src/infra/restart.js'

function tmp<T>(fn: (d: string) => T): T {
  const d = mkdtempSync(join(tmpdir(), 'root-req-'))
  try { return fn(d) } finally { rmSync(d, { recursive: true, force: true }) }
}
const st = (state: RootUpdateStatus['state'], extra: Partial<RootUpdateStatus> = {}): RootUpdateStatus =>
  ({ state, from: '1.2.3', at: 10, ...extra })

describe('requestRootUpdate', () => {
  it('writes the tiny request and leaves no temp file', () => tmp((d) => {
    requestRootUpdate(d, () => 1234)
    expect(readdirSync(d)).toEqual(['update-request.json'])
    const raw = readFileSync(join(d, 'update-request.json'), 'utf-8')
    expect(raw).toBe('{"want":"latest","at":1234}')
    expect(raw.length).toBeLessThan(4096)
    // Windows has no POSIX modes; the root request is only ever made on the Linux box.
    if (process.platform !== 'win32') expect(statSync(join(d, 'update-request.json')).mode & 0o077).toBe(0)
  }))
})

describe('readRootUpdateStatus', () => {
  it('reads a good file, null for missing or garbage', () => tmp((d) => {
    const p = join(d, 's.json')
    expect(readRootUpdateStatus(p)).toBeNull()
    writeFileSync(p, 'not json')
    expect(readRootUpdateStatus(p)).toBeNull()
    writeFileSync(p, '{"state":"bogus","from":"1.0.0","at":1}')
    expect(readRootUpdateStatus(p)).toBeNull()
    writeFileSync(p, '{"state":"updated","from":"1.0.0","to":"1.1.0","at":5}')
    expect(readRootUpdateStatus(p)).toEqual({ state: 'updated', from: '1.0.0', to: '1.1.0', reason: undefined, at: 5 })
  }))
})

describe('rootUpdateNotice', () => {
  it('uses the exact copy', () => {
    expect(rootUpdateNotice(st('updated', { to: '1.3.0' }))).toBe('Updated to v1.3.0.')
    expect(rootUpdateNotice(st('failed', { reason: 'disk full' }))).toBe('The update did not install: disk full. Still on v1.2.3.')
    expect(rootUpdateNotice(st('rolled_back', { to: '1.3.0' }))).toBe('v1.3.0 did not start, so I went back to v1.2.3.')
    expect(rootUpdateNotice(st('current'))).toBe('Already on the latest version, v1.2.3.')
    expect(rootUpdateNotice(st('running'))).toBeNull()
  })
  it('does not echo untrusted fields', () => {
    expect(rootUpdateNotice(st('failed', { reason: 'x'.repeat(201) }))).toBe('The update did not install. Still on v1.2.3.')
    expect(rootUpdateNotice(st('failed', { reason: 'bad\nline' }))).toBe('The update did not install. Still on v1.2.3.')
    expect(rootUpdateNotice(st('failed', { reason: 'ok', from: 'evil <b>' }))).toBe('The update did not install: ok.')
    expect(rootUpdateNotice(st('updated', { to: '1.3.0; rm' }))).toBe('The update finished.')
    expect(rootUpdateNotice(st('current', { from: 'zzz' }))).toBe('The update finished.')
    const rb = rootUpdateNotice(st('rolled_back', { to: 'nope' }))
    expect(rb).not.toContain('nope')
  })
})

describe('planUpdateCommand', () => {
  it('goes in place when not locked', () => {
    expect(planUpdateCommand(false, null)).toEqual({ kind: 'in_place' })
    expect(planUpdateCommand(false, st('running'))).toEqual({ kind: 'in_place' })
  })
  it('asks root when locked', () => {
    expect(planUpdateCommand(true, null)).toEqual({
      kind: 'ask_root', reply: "Updating now. I'll restart and tell you when it's done.",
    })
    expect(planUpdateCommand(true, st('updated', { to: '1.3.0' })).kind).toBe('ask_root')
  })
  it('refuses a second request while one runs', () => {
    expect(planUpdateCommand(true, st('running'), 20)).toEqual({ kind: 'already_running', reply: 'An update is already running.' })
  })
})

describe('boot notice', () => {
  it('keeps the timed-out mark across a restart', () => {
    const m: Record<string, string> = {}
    rememberRestartNotice({ chatId: 'c', toVersion: '1.3.0', timedOut: true }, (k, v) => { m[k] = v }, () => 99)
    expect(pendingRestartNotice((k) => m[k] ?? null)).toEqual({ chatId: 'c', toVersion: '1.3.0', at: 99, timedOut: true })
  })
  it('stores a timestamp with the restart notice', () => {
    const m: Record<string, string> = {}
    rememberRestartNotice({ chatId: 'c', toVersion: '1.3.0' }, (k, v) => { m[k] = v }, () => 99)
    expect(pendingRestartNotice((k) => m[k] ?? null)?.at).toBe(99)
    // an old notice without a timestamp still reads
    m.restart_notice = JSON.stringify({ chatId: 'c', toVersion: '1.0.0' })
    expect(pendingRestartNotice((k) => m[k] ?? null)?.at).toBeUndefined()
  })
})

describe('stale running guard', () => {
  it('treats a running status older than 10 minutes as not running', () => {
    const now = 100_000_000
    expect(planUpdateCommand(true, st('running', { at: now - 59 * 60_000 }), now).kind).toBe('already_running')
    expect(planUpdateCommand(true, st('running', { at: now - 61 * 60_000 }), now).kind).toBe('ask_root')
  })
})

describe('watchRootUpdate', () => {
  function rig(opts: { notice?: { at?: number } | null; statuses: (RootUpdateStatus | null)[]; patient?: boolean; startNow?: number }) {
    let notice: { chatId: string; toVersion: string; at?: number; timedOut?: boolean } | null =
      opts.notice === null ? null : { chatId: 'c', toVersion: '1.3.0', ...(opts.notice ?? { at: 100 }) }
    let t = opts.startNow ?? 1000
    let i = 0
    const sent: string[] = []
    const o = {
      patient: opts.patient,
      pending: () => notice,
      clear: () => { notice = null },
      markTimedOut: () => { if (notice) notice = { ...notice, timedOut: true } },
      read: () => opts.statuses[Math.min(i++, opts.statuses.length - 1)],
      now: () => t,
      sleep: async (ms: number) => { t += ms },
      send: async (_c: string, text: string) => { sent.push(text) },
    }
    return { o, sent, get notice() { return notice } }
  }

  it('boot: running then updated sends once and clears', async () => {
    const r = rig({ statuses: [st('running', { at: 200 }), st('running', { at: 200 }), st('updated', { to: '1.3.0', at: 300 })] })
    expect(await watchRootUpdate(r.o)).toBe('sent')
    expect(r.sent).toEqual(['Updated to v1.3.0.'])
    expect(r.notice).toBeNull()
  })
  it('boot: running then rolled_back sends the went-back copy', async () => {
    const r = rig({ statuses: [st('running', { at: 200 }), st('rolled_back', { to: '1.3.0', at: 300 })] })
    await watchRootUpdate(r.o)
    expect(r.sent).toEqual(['v1.3.0 did not start, so I went back to v1.2.3.'])
  })
  it('times out with the neutral line after 15 minutes, once, and gives up when root has died', async () => {
    let sentAt = -1
    const r = rig({ statuses: [st('running', { at: 900 })], startNow: 1000 })
    const send = r.o.send
    r.o.send = async (c, text) => { if (sentAt < 0) sentAt = r.o.now(); await send(c, text) }
    expect(await watchRootUpdate(r.o)).toBe('timeout')
    expect(r.sent).toEqual([UPDATE_TIMEOUT_NOTICE])
    expect(UPDATE_TIMEOUT_NOTICE).toBe("The update is taking longer than expected. I'll keep running on the current version.")
    // Staging runs under `running` too, so the line comes after 15 minutes.
    expect(sentAt - 1000).toBeGreaterThanOrEqual(15 * 60_000)
    expect(sentAt - 1000).toBeLessThan(16 * 60_000)
    // It kept watching until the running status went stale, then let go.
    expect(r.notice).toBeNull()
    expect(STALE_RUNNING_MS).toBe(60 * 60_000)
  })
  it('after the timeout line, still reports the final status, once (I3)', async () => {
    const running = Array.from({ length: 400 }, () => st('running', { at: 900 }))
    const r = rig({ patient: true, statuses: [...running, st('failed', { reason: 'npm ci failed', at: 2_000_000 })], startNow: 1000 })
    expect(await watchRootUpdate(r.o)).toBe('sent')
    expect(r.sent).toEqual([UPDATE_TIMEOUT_NOTICE, 'The update did not install: npm ci failed. Still on v1.2.3.'])
    expect(r.notice).toBeNull()
  })
  it('timeout, then a later boot with updated: the owner gets the timeout line, then the result (I3)', async () => {
    // The apply side times out; the process is then restarted by root before the watcher sees more.
    const r = rig({ patient: true, statuses: [st('running', { at: 900 })], startNow: 1000 })
    let stop = false
    const sleep = r.o.sleep
    r.o.sleep = async (ms) => { await sleep(ms); if (r.sent.length) stop = true; if (stop) throw new Error('restarted') }
    await expect(watchRootUpdate(r.o)).rejects.toThrow('restarted')
    expect(r.sent).toEqual([UPDATE_TIMEOUT_NOTICE])
    expect(r.notice).not.toBeNull()
    expect(r.notice?.timedOut).toBe(true)
    // Boot: the notice is still pending and root's final word is there.
    const boot = { ...r.o, patient: false, sleep, read: () => st('updated', { to: '1.3.0', at: 2_000_000 }) }
    expect(await watchRootUpdate(boot)).toBe('sent')
    expect(r.sent).toEqual([UPDATE_TIMEOUT_NOTICE, 'Updated to v1.3.0.'])
    expect(r.notice).toBeNull()
  })
  it('a boot watcher on a timed-out notice never repeats the timeout line', async () => {
    const r = rig({ notice: { at: 100, timedOut: true }, statuses: [st('running', { at: 900 })], startNow: 1000 })
    expect(await watchRootUpdate(r.o)).toBe('timeout')
    expect(r.sent).toEqual([])
    expect(r.notice).toBeNull()
  })
  it('a stale running status is a timeout at once', async () => {
    const r = rig({ statuses: [st('running', { at: 200 })], startNow: 200 + 61 * 60_000 })
    expect(await watchRootUpdate(r.o)).toBe('timeout')
    expect(r.sent).toEqual([UPDATE_TIMEOUT_NOTICE])
  })
  it('falls back when there is no newer status (not patient)', async () => {
    for (const statuses of [[null], [st('updated', { to: '1.3.0', at: 50 })]]) {
      const r = rig({ statuses })
      expect(await watchRootUpdate(r.o)).toBe('fallback')
      expect(r.sent).toEqual([])
      expect(r.notice).not.toBeNull()
    }
  })
  it('does nothing without a pending notice', async () => {
    const r = rig({ notice: null, statuses: [st('current', { at: 300 })] })
    expect(await watchRootUpdate(r.o)).toBe('none')
    expect(r.sent).toEqual([])
  })
  it('apply side: waits past an old status, then reports current once', async () => {
    const r = rig({ patient: true, statuses: [st('updated', { to: '1.0.0', at: 50 }), null, st('current', { at: 300 })] })
    expect(await watchRootUpdate(r.o)).toBe('sent')
    expect(r.sent).toEqual(['Already on the latest version, v1.2.3.'])
  })
  it('two watchers racing send one message', async () => {
    const r = rig({ patient: true, statuses: [st('current', { at: 300 })] })
    const [a, b] = await Promise.all([watchRootUpdate(r.o), watchRootUpdate({ ...r.o, patient: false })])
    expect(r.sent).toHaveLength(1)
    expect([a, b].sort()).toEqual(['none', 'sent'])
  })
})

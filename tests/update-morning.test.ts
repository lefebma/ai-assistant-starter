/** The morning what's-new message: boot classification, wording, and the quiet-hours hold. */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'

vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs')
  const { join } = require('node:path')
  const { tmpdir } = require('node:os')
  process.env['AGENT_STORE_DIR'] = mkdtempSync(join(tmpdir(), 'update-morning-'))
})

import { initDatabase } from '../src/db.js'
import {
  getPendingMorning,
  setPendingMorning,
  clearPendingMorning,
  recordAttempt,
  getAttempt,
  getFailure,
  recordFailure,
  clearFailure,
  clearAttempt,
} from '../src/update/auto-state.js'
import {
  classifyBoot,
  renderMorning,
  queueMorningMessage,
  runMorningOnce,
  versionsBetween,
  initMorningMessage,
  stopMorningMessage,
  settleRootFailure,
  MORNING_INTERVAL_MS,
  BOOT_MATCH_MS,
} from '../src/update/morning.js'
import type { RootUpdateStatus } from '../src/update/root-request.js'

const T = Date.parse('2026-12-10T08:00:00Z')
const attempt = { at: T, from: '1.0.0', to: '1.2.0' }
const st = (over: Partial<RootUpdateStatus>): RootUpdateStatus => ({ state: 'updated', from: '1.0.0', to: '1.2.0', at: T + 1000, ...over })

describe('classifyBoot', () => {
  it('unlocked: no status file, version bumped to the attempt target', () => {
    expect(classifyBoot(null, attempt, T + 5000, '1.2.0')).toEqual({ kind: 'updated', version: '1.2.0', from: '1.0.0' })
  })
  it('locked: updated status and version match', () => {
    expect(classifyBoot(st({}), attempt, T + 5000, '1.2.0')).toEqual({ kind: 'updated', version: '1.2.0', from: '1.0.0' })
  })
  it('failed and rolled_back with the matching target are failed', () => {
    expect(classifyBoot(st({ state: 'failed', reason: 'disk full' }), attempt, T + 5000, '1.0.0')).toEqual({ kind: 'failed', version: '1.2.0', reason: 'disk full' })
    expect(classifyBoot(st({ state: 'rolled_back' }), attempt, T + 5000, '1.0.0')).toEqual({ kind: 'failed', version: '1.2.0', reason: undefined })
  })
  it('failure for a different target is none', () => {
    expect(classifyBoot(st({ state: 'failed', to: '1.9.9' }), attempt, T + 5000, '1.0.0')).toEqual({ kind: 'none' })
  })
  it('no attempt (manual /update apply) is none, even when the version moved', () => {
    expect(classifyBoot(st({}), null, T + 5000, '1.2.0')).toEqual({ kind: 'none' })
  })
  it('stale running, or running at all, is none', () => {
    expect(classifyBoot(st({ state: 'running', at: T }), attempt, T + 2 * 3600_000, '1.0.0')).toEqual({ kind: 'none' })
    expect(classifyBoot(st({ state: 'running', at: T }), attempt, T + 60_000, '1.0.0')).toEqual({ kind: 'none' })
  })
  it('unlocked and still on the old version with no status is none', () => {
    expect(classifyBoot(null, attempt, T + 5000, '1.0.0')).toEqual({ kind: 'none' })
  })
})

describe('renderMorning', () => {
  it('bullets', () => {
    expect(renderMorning({ version: '1.2.0', bullets: ['**Quiet hours** for updates', 'Faster boot'] })).toBe(
      'Updated overnight to v1.2.0\n\n- **Quiet hours** for updates\n- Faster boot\n\nYou can turn overnight updates off in Settings, General.',
    )
  })
  it('no bullets', () => {
    expect(renderMorning({ version: '1.2.0', bullets: [] })).toBe('Updated overnight to v1.2.0\n\nYou can turn overnight updates off in Settings, General.')
  })
  it('failed', () => {
    const s = renderMorning({ version: '1.2.0', bullets: [], failed: 'disk full' })
    expect(s).toContain('v1.2.0')
    expect(s).toContain('disk full')
    expect(s).toContain('/update apply')
    expect(s).not.toContain('—')
  })
})

describe('versionsBetween', () => {
  const log = '## Unreleased\n\n## 1.3.0\n\n- c\n\n## 1.2.0\n\n- b\n\n## 1.1.0\n\n- a\n\n## 1.0.0\n\n- z\n'
  it('is newest first, from exclusive, to inclusive', () => {
    expect(versionsBetween(log, '1.0.0', '1.2.0')).toEqual(['1.2.0', '1.1.0'])
  })
  it('falls back to the target alone', () => {
    expect(versionsBetween('', '1.0.0', '1.2.0')).toEqual(['1.2.0'])
  })
})

describe('queueMorningMessage', () => {
  beforeAll(() => initDatabase())
  beforeEach(() => {
    clearPendingMorning()
    clearFailure()
    clearAttempt()
  })
  it('updated: stores pending, clears the failure and the attempt', async () => {
    recordFailure('1.2.0', T)
    recordAttempt(attempt)
    await queueMorningMessage({ status: () => null, runningVersion: '1.2.0', now: () => T + 5000 })
    expect(getPendingMorning()).toEqual({ version: '1.2.0', from: '1.0.0', at: T + 5000 })
    expect(getFailure()).toBeNull()
    expect(getAttempt()).toBeNull()
  })
  it('failed: records the failure, stores pending, keeps the attempt, and a second boot does not count again', async () => {
    recordAttempt(attempt)
    const deps = { status: () => st({ state: 'failed', reason: 'boom' }), runningVersion: '1.0.0', now: () => T + 5000 }
    await queueMorningMessage(deps)
    expect(getFailure()?.count).toBe(1)
    expect(getPendingMorning()?.failed).toBe('boom')
    expect(getAttempt()?.at).toBe(T)
    await queueMorningMessage(deps)
    expect(getFailure()?.count).toBe(1)
  })
  it('none: stores nothing and keeps the attempt', async () => {
    recordAttempt(attempt)
    await queueMorningMessage({ status: () => null, runningVersion: '1.0.0', now: () => T + 5000 })
    expect(getPendingMorning()).toBeNull()
    expect(getAttempt()?.at).toBe(T)
  })
  it('an unsent pending keeps its earliest from', async () => {
    recordAttempt(attempt)
    await queueMorningMessage({ status: () => null, runningVersion: '1.2.0', now: () => T + 5000 })
    recordAttempt({ at: T + 9000, from: '1.2.0', to: '1.3.0' })
    await queueMorningMessage({ status: () => null, runningVersion: '1.3.0', now: () => T + 9500 })
    expect(getPendingMorning()).toEqual({ version: '1.3.0', from: '1.0.0', at: T + 9500 })
  })
})

describe('runMorningOnce', () => {
  beforeAll(() => initDatabase())
  beforeEach(() => {
    clearPendingMorning()
    setPendingMorning({ version: '1.2.0', from: '1.0.0', at: T })
  })
  const NIGHT = Date.parse('2026-12-10T07:00:00Z') // 02:00 Toronto
  const DAY = Date.parse('2026-12-10T13:00:00Z') // 08:00 Toronto
  const quiet = () => ({ start: '22:00', end: '07:00' })
  const mk = (now: number, sent: string[], over: Record<string, unknown> = {}) => ({
    notify: async (t: string) => { sent.push(t) },
    changelog: async (v: string) => `## ${v}\n\n- note for ${v}`,
    versions: () => ['1.2.0', '1.1.0'],
    now: () => now,
    timeZone: () => 'America/Toronto',
    quiet,
    ...over,
  })

  it('holds inside quiet hours', async () => {
    const sent: string[] = []
    expect(await runMorningOnce(mk(NIGHT, sent))).toBe(false)
    expect(sent).toEqual([])
    expect(getPendingMorning()).not.toBeNull()
  })
  it('sends once after quiet hours, then nothing', async () => {
    const sent: string[] = []
    expect(await runMorningOnce(mk(DAY, sent))).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('v1.2.0')
    expect(sent[0]).toContain('note for 1.2.0')
    expect(sent[0]).toContain('note for 1.1.0')
    expect(await runMorningOnce(mk(DAY, sent))).toBe(false)
    expect(sent).toHaveLength(1)
    expect(getPendingMorning()).toBeNull()
  })
  it('honours quiet hours changed between queue and send', async () => {
    const sent: string[] = []
    // 08:00 is inside a window changed to 07:00-09:00 after the message was queued.
    expect(await runMorningOnce(mk(DAY, sent, { quiet: () => ({ start: '07:00', end: '09:00' }) }))).toBe(false)
    expect(sent).toEqual([])
  })
  it('honours a time zone changed between queue and send', async () => {
    const sent: string[] = []
    // 13:00Z is 08:00 in Toronto (awake) but 22:00 in Tokyo, inside the 22:00-07:00 quiet window.
    expect(await runMorningOnce(mk(DAY, sent, { timeZone: () => 'Asia/Tokyo' }))).toBe(false)
    expect(sent).toEqual([])
  })
  it('keeps pending when the send fails', async () => {
    expect(await runMorningOnce(mk(DAY, [], { notify: async () => { throw new Error('down') } }))).toBe(false)
    expect(getPendingMorning()).not.toBeNull()
  })
  it('caps at six bullets, newest first, and survives a failed changelog fetch', async () => {
    const sent: string[] = []
    const versions = ['1.8.0', '1.7.0', '1.6.0', '1.5.0', '1.4.0', '1.3.0', '1.2.0']
    setPendingMorning({ version: '1.8.0', from: '1.1.0', at: T })
    await runMorningOnce(mk(DAY, sent, {
      versions: () => versions,
      changelog: async (v: string) => { if (v === '1.7.0') throw new Error('x'); return `## ${v}\n\n- n${v}\n- m${v}` },
    }))
    const lines = sent[0].split('\n').filter((l) => l.startsWith('- '))
    expect(lines).toHaveLength(6)
    expect(lines[0]).toBe('- n1.8.0')
    expect(sent[0]).not.toContain('n1.7.0')
  })
  it('failed variant sends the failure text', async () => {
    const sent: string[] = []
    setPendingMorning({ version: '1.2.0', from: '1.0.0', at: T, failed: 'disk full' })
    await runMorningOnce(mk(DAY, sent))
    expect(sent[0]).toContain('/update apply')
  })
  it('never rejects from the timer', async () => {
    vi.useFakeTimers()
    try {
      initMorningMessage(mk(DAY, [], { notify: async () => { throw new Error('x') } }) as never)
      await vi.advanceTimersByTimeAsync(5 * 60_000)
    } finally {
      stopMorningMessage()
      vi.useRealTimers()
    }
  })
})

describe('classifyBoot timing and drift (final review fixes 6, 7)', () => {
  it('a match more than 3 hours after the attempt is stale, not "updated overnight"', () => {
    expect(BOOT_MATCH_MS).toBe(3 * 3600_000)
    expect(classifyBoot(null, attempt, T + 3 * 3600_000, '1.2.0').kind).toBe('updated')
    expect(classifyBoot(null, attempt, T + 3 * 3600_000 + 1, '1.2.0')).toEqual({ kind: 'stale' })
  })
  it('running a version newer than from that is not the target is drift', () => {
    expect(classifyBoot(null, attempt, T + 5000, '1.3.0')).toEqual({ kind: 'drift', version: '1.2.0' })
    expect(classifyBoot(null, attempt, T + 5000, '1.1.0')).toEqual({ kind: 'drift', version: '1.2.0' })
  })
})

describe('queueMorningMessage stale and drift (final review fixes 6, 7)', () => {
  beforeAll(() => initDatabase())
  beforeEach(() => {
    clearPendingMorning()
    clearFailure()
    clearAttempt()
  })
  it('a manual /update apply days later to the attempt target says nothing and retires the attempt', async () => {
    recordAttempt(attempt)
    await queueMorningMessage({ status: () => null, runningVersion: '1.2.0', now: () => T + 2 * 24 * 3600_000 })
    expect(getPendingMorning()).toBeNull()
    expect(getAttempt()).toEqual({ ...attempt, handled: true })
    // It can never match later.
    await queueMorningMessage({ status: () => null, runningVersion: '1.2.0', now: () => T + 3 * 24 * 3600_000 })
    expect(getPendingMorning()).toBeNull()
  })
  it('drift: counts one failure for the target, marks it handled, says nothing, and never counts it again', async () => {
    recordAttempt(attempt)
    const deps = { status: () => null, runningVersion: '1.3.0', now: () => T + 5000 }
    await queueMorningMessage(deps)
    expect(getFailure()).toEqual({ version: '1.2.0', count: 1, at: T + 5000 })
    expect(getAttempt()).toEqual({ ...attempt, handled: true })
    expect(getPendingMorning()).toBeNull()
    await queueMorningMessage(deps)
    expect(getFailure()?.count).toBe(1)
  })
})

describe('settleRootFailure (final review fix 2)', () => {
  beforeAll(() => initDatabase())
  beforeEach(() => {
    clearPendingMorning()
    clearFailure()
    clearAttempt()
  })
  it('counts a root failure that left the bot running, once', () => {
    recordAttempt(attempt)
    const s = st({ state: 'failed', reason: 'no space' })
    expect(settleRootFailure(s, T + 60_000)).toBe(true)
    expect(getFailure()).toEqual({ version: '1.2.0', count: 1, at: T + 60_000 })
    expect(getPendingMorning()).toEqual({ version: '1.2.0', from: '1.0.0', at: T + 60_000, failed: 'no space' })
    expect(getAttempt()).toEqual({ ...attempt, handled: true })
    expect(settleRootFailure(s, T + 120_000)).toBe(false)
    expect(getFailure()?.count).toBe(1)
  })
  it('and a boot after it does not count it again', async () => {
    recordAttempt(attempt)
    const s = st({ state: 'rolled_back' })
    settleRootFailure(s, T + 60_000)
    await queueMorningMessage({ status: () => s, runningVersion: '1.0.0', now: () => T + 90_000 })
    expect(getFailure()?.count).toBe(1)
  })
  it('ignores a status for another target, an older status, or a non-terminal one', () => {
    recordAttempt(attempt)
    expect(settleRootFailure(st({ state: 'failed', to: '1.9.9' }), T + 60_000)).toBe(false)
    expect(settleRootFailure(st({ state: 'failed', at: T - 1 }), T + 60_000)).toBe(false)
    expect(settleRootFailure(st({ state: 'running' }), T + 60_000)).toBe(false)
    expect(settleRootFailure(null, T + 60_000)).toBe(false)
    expect(getFailure()).toBeNull()
  })
  it('runMorningOnce settles a root failure before anything else and then tells it', async () => {
    recordAttempt(attempt)
    const sent: string[] = []
    const DAY = Date.parse('2026-12-10T13:00:00Z')
    await runMorningOnce({
      notify: async (t) => { sent.push(t) },
      changelog: async () => null,
      status: () => st({ state: 'failed', reason: 'no space' }),
      now: () => DAY,
      timeZone: () => 'America/Toronto',
      quiet: () => ({ start: '22:00', end: '07:00' }),
    })
    expect(getFailure()?.count).toBe(1)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('no space')
  })
})

describe('morning message hardening (final review fixes 9, 11)', () => {
  beforeAll(() => initDatabase())
  beforeEach(() => clearPendingMorning())
  it('a slow pass is not overlapped by the next tick', async () => {
    vi.useFakeTimers()
    try {
      setPendingMorning({ version: '1.2.0', from: '1.0.0', at: T })
      let release!: () => void
      const gate = new Promise<void>((r) => { release = r })
      let sends = 0
      initMorningMessage({
        notify: async () => { sends++; await gate },
        changelog: async () => null,
        now: () => Date.parse('2026-12-10T13:00:00Z'),
        timeZone: () => 'America/Toronto',
        quiet: () => ({ start: '22:00', end: '07:00' }),
      })
      await vi.advanceTimersByTimeAsync(MORNING_INTERVAL_MS * 3)
      expect(sends).toBe(1)
      release()
      await vi.advanceTimersByTimeAsync(MORNING_INTERVAL_MS)
      expect(sends).toBe(1)
    } finally {
      stopMorningMessage()
      vi.useRealTimers()
    }
  })
  it('a failure reason with control characters or too long is not echoed', () => {
    const bad = renderMorning({ version: '1.2.0', bullets: [], failed: 'evil\u001b[31m text' })
    expect(bad).not.toContain('evil')
    expect(bad).toContain('did not go through.')
    const long = renderMorning({ version: '1.2.0', bullets: [], failed: 'x'.repeat(201) })
    expect(long).not.toContain('xxx')
    expect(renderMorning({ version: '1.2.0', bullets: [], failed: 'disk full' })).toContain('(disk full)')
  })
})

describe('a held restart keeps its morning message (final fix round)', () => {
  it('an attempt whose restart was held is "updated" whenever it boots on the target', () => {
    const h = { ...attempt, restartHeld: true }
    expect(classifyBoot(null, h, T + 30 * 3600_000, '1.2.0')).toEqual({ kind: 'updated', version: '1.2.0', from: '1.0.0' })
    expect(classifyBoot(null, h, T + 30 * 3600_000, '1.0.0')).toEqual({ kind: 'stale' })
  })
})

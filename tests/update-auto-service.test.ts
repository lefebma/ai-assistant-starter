/** The overnight auto-install timer pass: attempt record before the install request, refusals, notice suppression. */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'

vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs')
  const { join } = require('node:path')
  const { tmpdir } = require('node:os')
  process.env['AGENT_STORE_DIR'] = mkdtempSync(join(tmpdir(), 'update-auto-service-'))
})

import { initDatabase, setAppState } from '../src/db.js'
import { setAutoUpdate, getAttempt, recordFailure, clearFailure, getFailure, getPendingMorning, clearPendingMorning } from '../src/update/auto-state.js'
import { addItem, hasQueuedForChat } from '../src/web/queue.js'
import { runAutoUpdateOnce, autoWillInstall, initAutoUpdate, stopAutoUpdate, AUTO_CHECK_INTERVAL_MS, makeInstaller, installBlockedReason, type AutoUpdateDeps } from '../src/update/auto-service.js'
import { decideNotice, type NoticeInput } from '../src/update/notice.js'

const NOW = Date.parse('2026-12-10T07:00:00Z') // 02:00 Toronto
const PUBLISHED = NOW - 72 * 3600_000

function deps(over: Partial<AutoUpdateDeps> = {}, calls: string[] = []): AutoUpdateDeps {
  return {
    check: async () => ({ currentVersion: '1.0.0', latestVersion: '1.1.0', updateAvailable: true }),
    release: async () => ({ tag: 'v1.1.0', publishedAt: PUBLISHED }),
    changelogText: async () => '## 1.1.0\n\nNice.',
    busy: () => false,
    restartPending: () => false,
    requestInstall: () => { calls.push('install') },
    now: () => NOW,
    timeZone: () => 'America/Toronto',
    quiet: () => ({ start: '22:00', end: '07:00' }),
    ...over,
  }
}

describe('runAutoUpdateOnce', () => {
  beforeAll(() => initDatabase())
  beforeEach(() => {
    setAutoUpdate(true)
    clearFailure()
    clearPendingMorning()
    setAppState('general.autoUpdateAttempt', 'null')
  })

  it('has a 30 minute interval', () => {
    expect(AUTO_CHECK_INTERVAL_MS).toBe(30 * 60_000)
  })

  it('records the attempt before requesting the install, once', async () => {
    const calls: string[] = []
    const d = deps({
      requestInstall: () => {
        // The record must already be on disk when the request goes out.
        calls.push(getAttempt() ? 'install-after-record' : 'install-before-record')
      },
    })
    const r = await runAutoUpdateOnce(d)
    expect(r).toEqual({ install: true, version: '1.1.0' })
    expect(calls).toEqual(['install-after-record'])
    expect(getAttempt()).toEqual({ at: NOW, from: '1.0.0', to: '1.1.0' })
  })

  it.each([
    ['switch off', () => setAutoUpdate(false), {}],
    ['busy', () => {}, { busy: () => true }],
    ['restart pending', () => {}, { restartPending: () => true }],
    ['no update', () => {}, { check: async () => ({ currentVersion: '1.1.0', latestVersion: '1.1.0', updateAvailable: false }) }],
    ['too new', () => {}, { release: async () => ({ tag: 'v1.1.0', publishedAt: NOW - 3600_000 }) }],
    ['manual release', () => {}, { changelogText: async () => '## 1.1.0\n\nManual update: run the installer.' }],
    ['outside quiet hours', () => {}, { now: () => Date.parse('2026-12-10T17:00:00Z') }],
    ['no quiet hours', () => {}, { quiet: () => null }],
    ['failed twice', () => { recordFailure('1.1.0', NOW - 1); recordFailure('1.1.0', NOW) }, {}],
  ])('never installs when %s', async (_n, setup, over) => {
    setup()
    const calls: string[] = []
    const r = await runAutoUpdateOnce(deps(over as Partial<AutoUpdateDeps>, calls))
    expect(r.install).toBe(false)
    expect(calls).toEqual([])
    expect(getAttempt()).toBeNull()
  })

  it('does nothing when the check or release lookup throws', async () => {
    const calls: string[] = []
    const r = await runAutoUpdateOnce(deps({ release: async () => { throw new Error('offline') } }, calls))
    expect(r.install).toBe(false)
    expect(calls).toEqual([])
  })

  it('counts a request that throws as a failure: attempt kept and handled, failed message queued', async () => {
    const r = await runAutoUpdateOnce(deps({ requestInstall: () => { throw new Error('disk') } }))
    expect(r.install).toBe(false)
    expect(getAttempt()).toEqual({ at: NOW, from: '1.0.0', to: '1.1.0', handled: true })
    expect(getFailure()).toEqual({ version: '1.1.0', count: 1, at: NOW })
    expect(getPendingMorning()).toMatchObject({ version: '1.1.0', failed: expect.any(String) })
  })

  it('never rejects and never installs when a store or settings read throws', async () => {
    const calls: string[] = []
    const r = await runAutoUpdateOnce(deps({ quiet: () => { throw new Error('db gone') } }, calls))
    expect(r.install).toBe(false)
    expect(calls).toEqual([])
  })

  it('never rejects when busy() throws', async () => {
    const r = await runAutoUpdateOnce(deps({ busy: () => { throw new Error('boom') } }))
    expect(r.install).toBe(false)
  })

  it('a slow pass is not overlapped by the next tick', async () => {
    vi.useFakeTimers()
    try {
      let release!: () => void
      const gate = new Promise<void>((r) => { release = r })
      let checks = 0
      const d = deps({ check: async () => { checks++; await gate; return { currentVersion: '1.0.0', latestVersion: '1.0.0', updateAvailable: false } } })
      initAutoUpdate(d)
      await vi.advanceTimersByTimeAsync(AUTO_CHECK_INTERVAL_MS * 3)
      expect(checks).toBe(1)
      release()
      await vi.advanceTimersByTimeAsync(AUTO_CHECK_INTERVAL_MS)
      expect(checks).toBe(2)
    } finally {
      stopAutoUpdate()
      vi.useRealTimers()
    }
  })
})

describe('autoWillInstall (notice suppression gate)', () => {
  beforeAll(() => initDatabase())
  beforeEach(() => {
    setAutoUpdate(true)
    clearFailure()
  })
  const QUIET = { start: '22:00', end: '07:00' }
  const will = (over: Partial<Parameters<typeof autoWillInstall>[0]> = {}) =>
    autoWillInstall({ version: '1.1.0', manual: false, publishedAt: PUBLISHED, now: NOW, quiet: QUIET, ...over })

  it('is true while the switch is on, the release is not manual and failures are under the limit', () => {
    expect(will()).toBe(true)
    recordFailure('1.1.0', NOW)
    expect(will()).toBe(true)
  })

  it('is false when off, manual, or after two failures of that version', () => {
    setAutoUpdate(false)
    expect(will()).toBe(false)
    setAutoUpdate(true)
    expect(will({ manual: true })).toBe(false)
    recordFailure('1.1.0', NOW)
    recordFailure('1.1.0', NOW)
    expect(will()).toBe(false)
    expect(will({ version: '1.2.0' })).toBe(true)
  })

  it('is false with no quiet hours, or quiet hours too short to install in (final review fix 3)', () => {
    expect(will({ quiet: null })).toBe(false)
    expect(will({ quiet: { start: '02:00', end: '03:00' } })).toBe(false)
    expect(will({ quiet: { start: '01:00', end: '03:00' } })).toBe(true)
  })

  it('is false once the release has sat 72 hours past its soak without installing (final review fix 3)', () => {
    const soakEnd = NOW - 48 * 3600_000
    expect(will({ publishedAt: soakEnd - 72 * 3600_000 })).toBe(true)
    expect(will({ publishedAt: soakEnd - 72 * 3600_000 - 1 })).toBe(false)
  })

  it('is false when the box cannot install it: unknown age, unreadable notes, or blocked', () => {
    expect(will({ publishedAt: null })).toBe(false)
    expect(will({ manual: null })).toBe(false)
    expect(will({ blocked: true })).toBe(false)
  })
})

describe('decideNotice with autoWillInstall', () => {
  const BASE: NoticeInput = {
    currentVersion: '1.0.0', latestVersion: '1.1.0', updateAvailable: true,
    inQuietHours: false, restartPending: false, state: { announced: '' }, autoWillInstall: false,
  }
  it('stays quiet while auto-update will install it', () => {
    expect(decideNotice({ ...BASE, autoWillInstall: true })).toEqual({ announce: false, reason: 'auto-update will install it' })
  })
  it('announces again once auto-update will not install it', () => {
    expect(decideNotice(BASE)).toEqual({ announce: true, version: '1.1.0' })
  })
})

describe('queued web messages count as busy', () => {
  beforeAll(() => initDatabase())
  it('hasQueuedForChat sees a waiting message for that chat only', () => {
    expect(hasQueuedForChat('chat-q')).toBe(false)
    addItem({ conversationId: 'c1', chatId: 'chat-q', clientId: 'x', text: 'hi', attachments: [], pastes: [], state: 'queued' })
    expect(hasQueuedForChat('chat-q')).toBe(true)
    expect(hasQueuedForChat('other')).toBe(false)
  })
})

describe('install path safety (final review fixes 1, 5, 6)', () => {
  beforeAll(() => initDatabase())
  beforeEach(() => {
    setAutoUpdate(true)
    clearFailure()
    clearPendingMorning()
    setAppState('general.autoUpdateAttempt', 'null')
  })

  it('an install that reports failure is counted, queued for the morning and marked handled', async () => {
    const r = await runAutoUpdateOnce(deps({ requestInstall: async () => ({ success: false, reason: 'npm ci failed' }) }))
    expect(r.install).toBe(false)
    expect(getFailure()).toEqual({ version: '1.1.0', count: 1, at: NOW })
    expect(getPendingMorning()).toEqual({ version: '1.1.0', from: '1.0.0', at: NOW, failed: 'npm ci failed' })
    expect(getAttempt()).toEqual({ at: NOW, from: '1.0.0', to: '1.1.0', handled: true })
  })

  it('passes the approved version to the install request', async () => {
    const got: unknown[] = []
    await runAutoUpdateOnce(deps({ requestInstall: async (v) => { got.push(v); return { success: true } } }))
    expect(got).toEqual(['1.1.0'])
  })

  it('an install that succeeds leaves the attempt for the boot to classify', async () => {
    const r = await runAutoUpdateOnce(deps({ requestInstall: async () => ({ success: true }) }))
    expect(r).toEqual({ install: true, version: '1.1.0' })
    expect(getFailure()).toBeNull()
    expect(getAttempt()).toEqual({ at: NOW, from: '1.0.0', to: '1.1.0' })
  })

  it('never installs, and never touches anything, when the box cannot install by itself', async () => {
    const calls: string[] = []
    let checked = false
    const r = await runAutoUpdateOnce(deps({
      installBlocked: () => 'cannot restart itself after an update',
      check: async () => { checked = true; return { currentVersion: '1.0.0', latestVersion: '1.1.0', updateAvailable: true } },
    }, calls))
    expect(r).toEqual({ install: false, reason: 'cannot restart itself after an update' })
    expect(calls).toEqual([])
    expect(checked).toBe(false)
    expect(getAttempt()).toBeNull()
  })

  it('refuses when the release notes cannot be read', async () => {
    const calls: string[] = []
    const r = await runAutoUpdateOnce(deps({ changelogText: async () => null }, calls))
    expect(r).toEqual({ install: false, reason: 'could not read release notes' })
    expect(calls).toEqual([])
    const r2 = await runAutoUpdateOnce(deps({ changelogText: async () => { throw new Error('offline') } }, calls))
    expect(r2).toEqual({ install: false, reason: 'could not read release notes' })
    expect(calls).toEqual([])
  })

  it('refuses when the latest GitHub release is not the offered version (unreleased main)', async () => {
    const calls: string[] = []
    const r = await runAutoUpdateOnce(deps({ release: async () => ({ tag: 'v1.0.5', publishedAt: PUBLISHED }) }, calls))
    expect(r).toEqual({ install: false, reason: 'latest release does not match the offered version' })
    expect(calls).toEqual([])
  })

  it('refuses when a newer release lands between the decision and the install', async () => {
    const calls: string[] = []
    let n = 0
    const r = await runAutoUpdateOnce(deps({
      check: async () => (++n === 1
        ? { currentVersion: '1.0.0', latestVersion: '1.1.0', updateAvailable: true }
        : { currentVersion: '1.0.0', latestVersion: '1.2.0', updateAvailable: true }),
    }, calls))
    expect(r).toEqual({ install: false, reason: 'the latest release changed while deciding' })
    expect(calls).toEqual([])
    expect(getAttempt()).toBeNull()
  })

  it('refuses when the release publish time changes between the decision and the install', async () => {
    const calls: string[] = []
    let n = 0
    const r = await runAutoUpdateOnce(deps({
      release: async () => ({ tag: 'v1.1.0', publishedAt: ++n === 1 ? PUBLISHED : PUBLISHED + 1000 }),
    }, calls))
    expect(r).toEqual({ install: false, reason: 'the latest release changed while deciding' })
    expect(calls).toEqual([])
  })
})

describe('makeInstaller and installBlockedReason (final review fix 1)', () => {
  const mk = (calls: string[], over: Record<string, unknown> = {}) => makeInstaller({
    locked: () => false,
    requestRoot: () => { calls.push('root') },
    apply: async (v: string) => { calls.push(`apply ${v}`); return { success: true, message: 'ok' } },
    restart: () => { calls.push('restart') },
    busy: () => false,
    ...over,
  })

  it('locked layout: asks root and nothing else', async () => {
    const calls: string[] = []
    expect(await mk(calls, { locked: () => true })('1.1.0')).toBeUndefined()
    expect(calls).toEqual(['root'])
  })

  it('unlocked layout: applies exactly the approved version in process and restarts on success', async () => {
    const calls: string[] = []
    expect(await mk(calls)('1.1.0')).toEqual({ success: true, reason: 'ok' })
    expect(calls).toEqual(['apply 1.1.0', 'restart'])
  })

  it('unlocked layout: a failed apply does not restart and reports the reason', async () => {
    const calls: string[] = []
    const r = await mk(calls, { apply: async (v: string) => { calls.push(`apply ${v}`); return { success: false, message: 'download failed' } } })('1.1.0')
    expect(r).toEqual({ success: false, reason: 'download failed' })
    expect(calls).toEqual(['apply 1.1.0'])
  })

  it('unlocked layout: work that started during the install holds the restart (it waits for the next boot)', async () => {
    const calls: string[] = []
    const r = await mk(calls, { busy: () => true })('1.1.0')
    expect(r).toEqual({ success: true, reason: 'ok', restartHeld: true })
    expect(calls).toEqual(['apply 1.1.0'])
  })

  it('an unlocked box that cannot restart itself is blocked; a locked one never is', () => {
    expect(installBlockedReason({ locked: false, canSelfRestart: false })).toBe('cannot restart itself after an update')
    expect(installBlockedReason({ locked: false, canSelfRestart: true })).toBeNull()
    expect(installBlockedReason({ locked: true, canSelfRestart: false })).toBeNull()
  })
})

describe('a root failure that left the bot running (final review fix 2)', () => {
  beforeAll(() => initDatabase())
  beforeEach(() => {
    clearFailure()
    clearPendingMorning()
    setAppState('general.autoUpdateAttempt', 'null')
  })

  it('is counted at the start of a pass, even with the switch off', async () => {
    setAutoUpdate(false)
    setAppState('general.autoUpdateAttempt', JSON.stringify({ at: NOW - 3600_000, from: '1.0.0', to: '1.1.0' }))
    const r = await runAutoUpdateOnce(deps({
      rootStatus: () => ({ state: 'rolled_back', from: '1.0.0', to: '1.1.0', at: NOW - 1800_000 }),
    }))
    expect(r).toEqual({ install: false, reason: 'auto-update is off' })
    expect(getFailure()).toEqual({ version: '1.1.0', count: 1, at: NOW })
    expect(getAttempt()?.handled).toBe(true)
    expect(getPendingMorning()?.failed).toBe('')
  })
})

describe('a held restart is retried on the next quiet pass', () => {
  beforeAll(() => initDatabase())
  beforeEach(() => {
    setAutoUpdate(true)
    clearFailure()
    clearPendingMorning()
    setAppState('general.autoUpdateAttempt', 'null')
  })
  const held = () => setAppState('general.autoUpdateAttempt', JSON.stringify({ at: NOW - 1800_000, from: '1.0.0', to: '1.1.0', restartHeld: true }))

  it('a successful install whose restart was held marks the attempt', async () => {
    await runAutoUpdateOnce(deps({ requestInstall: async () => ({ success: true, restartHeld: true }) }))
    expect(getAttempt()).toEqual({ at: NOW, from: '1.0.0', to: '1.1.0', restartHeld: true })
  })

  it('restarts once nothing is running', async () => {
    held()
    const calls: string[] = []
    const r = await runAutoUpdateOnce(deps({ restartPending: () => true, diskVersion: () => '1.1.0', restart: () => { calls.push('restart') } }, calls))
    expect(calls).toEqual(['restart'])
    expect(r).toEqual({ install: false, reason: 'restarting into the installed update' })
  })

  it('keeps waiting while busy', async () => {
    held()
    const calls: string[] = []
    const r = await runAutoUpdateOnce(deps({ busy: () => true, restartPending: () => true, diskVersion: () => '1.1.0', restart: () => { calls.push('restart') } }, calls))
    expect(calls).toEqual([])
    expect(r).toEqual({ install: false, reason: 'restart held until the work in progress is done' })
  })

  it('does nothing outside quiet hours, for an attempt it did not hold, or when the files are not the target', async () => {
    const calls: string[] = []
    const base = { restartPending: () => true, diskVersion: () => '1.1.0', restart: () => { calls.push('restart') } }
    held()
    await runAutoUpdateOnce(deps({ ...base, now: () => Date.parse('2026-12-10T17:00:00Z') }, calls))
    await runAutoUpdateOnce(deps({ ...base, diskVersion: () => '1.2.0' }, calls))
    await runAutoUpdateOnce(deps({ ...base, restartPending: () => false, check: async () => ({ currentVersion: '1.1.0', latestVersion: '1.1.0', updateAvailable: false }) }, calls))
    setAppState('general.autoUpdateAttempt', JSON.stringify({ at: NOW - 1800_000, from: '1.0.0', to: '1.1.0' }))
    await runAutoUpdateOnce(deps(base, calls))
    expect(calls).toEqual([])
  })
})

describe('every skipped release is checked for a manual-update marker', () => {
  beforeAll(() => initDatabase())
  beforeEach(() => {
    setAutoUpdate(true)
    clearFailure()
    clearPendingMorning()
    setAppState('general.autoUpdateAttempt', 'null')
  })
  const LOG = '# Changelog\n\n## 1.1.0 - 2026-12-01\n\n- Nice.\n\n## 1.0.5 - 2026-11-20\n\n- **Manual update:** moves the store.\n\n## 1.0.0\n\n- Old.\n'

  it('refuses when a release between the current and the latest is manual', async () => {
    const calls: string[] = []
    const asked: string[] = []
    const r = await runAutoUpdateOnce(deps({ changelogText: async (v) => { asked.push(v); return LOG } }, calls))
    expect(r).toEqual({ install: false, reason: 'release is marked as a manual update' })
    expect(asked).toEqual(['1.1.0'])
    expect(calls).toEqual([])
  })

  it('installs when no release in the span is manual', async () => {
    const r = await runAutoUpdateOnce(deps({ changelogText: async () => LOG.replace('**Manual update:** moves the store.', 'Smaller.') }))
    expect(r).toEqual({ install: true, version: '1.1.0' })
  })
})

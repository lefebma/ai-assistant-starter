/** The overnight auto-install timer pass: attempt record before the install request, refusals, notice suppression. */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'

vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs')
  const { join } = require('node:path')
  const { tmpdir } = require('node:os')
  process.env['AGENT_STORE_DIR'] = mkdtempSync(join(tmpdir(), 'update-auto-service-'))
})

import { initDatabase, setAppState } from '../src/db.js'
import { setAutoUpdate, getAttempt, recordFailure, clearFailure } from '../src/update/auto-state.js'
import { addItem, hasQueuedForChat } from '../src/web/queue.js'
import { runAutoUpdateOnce, autoWillInstall, initAutoUpdate, stopAutoUpdate, AUTO_CHECK_INTERVAL_MS, type AutoUpdateDeps } from '../src/update/auto-service.js'
import { decideNotice, type NoticeInput } from '../src/update/notice.js'

const NOW = Date.parse('2026-12-10T07:00:00Z') // 02:00 Toronto
const PUBLISHED = NOW - 72 * 3600_000

function deps(over: Partial<AutoUpdateDeps> = {}, calls: string[] = []): AutoUpdateDeps {
  return {
    check: async () => ({ currentVersion: '1.0.0', latestVersion: '1.1.0', updateAvailable: true }),
    release: async () => ({ publishedAt: PUBLISHED }),
    changelog: async () => '## 1.1.0\n\nNice.',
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
    ['too new', () => {}, { release: async () => ({ publishedAt: NOW - 3600_000 }) }],
    ['manual release', () => {}, { changelog: async () => '## 1.1.0\n\nManual update: run the installer.' }],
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

  it('still reports no install (attempt kept, so the retry gap applies) when the request throws', async () => {
    const r = await runAutoUpdateOnce(deps({ requestInstall: () => { throw new Error('disk') } }))
    expect(r.install).toBe(false)
    expect(getAttempt()).toEqual({ at: NOW, from: '1.0.0', to: '1.1.0' })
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

  it('is true while the switch is on, the release is not manual and failures are under the limit', () => {
    expect(autoWillInstall('1.1.0', false)).toBe(true)
    recordFailure('1.1.0', NOW)
    expect(autoWillInstall('1.1.0', false)).toBe(true)
  })

  it('is false when off, manual, or after two failures of that version', () => {
    setAutoUpdate(false)
    expect(autoWillInstall('1.1.0', false)).toBe(false)
    setAutoUpdate(true)
    expect(autoWillInstall('1.1.0', true)).toBe(false)
    recordFailure('1.1.0', NOW)
    recordFailure('1.1.0', NOW)
    expect(autoWillInstall('1.1.0', false)).toBe(false)
    expect(autoWillInstall('1.2.0', false)).toBe(true)
  })
})

describe('decideNotice with autoWillInstall', () => {
  const BASE: NoticeInput = {
    currentVersion: '1.0.0', latestVersion: '1.1.0', updateAvailable: true,
    localHour: 10, restartPending: false, state: { announced: '' }, autoWillInstall: false,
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

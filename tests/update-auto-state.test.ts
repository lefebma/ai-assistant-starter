/** Auto-update state in app_state: defaults, failure counting, corrupt values. */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'

vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs')
  const { join } = require('node:path')
  const { tmpdir } = require('node:os')
  process.env['AGENT_STORE_DIR'] = mkdtempSync(join(tmpdir(), 'update-auto-state-'))
})

import { initDatabase, setAppState } from '../src/db.js'
import {
  getAutoUpdate,
  setAutoUpdate,
  getFailure,
  recordFailure,
  clearFailure,
  getAttempt,
  recordAttempt,
  getPendingMorning,
  setPendingMorning,
  clearPendingMorning,
} from '../src/update/auto-state.js'

const KEYS = [
  'general.autoUpdate',
  'general.autoUpdateFailure',
  'general.autoUpdateAttempt',
  'general.autoUpdatePendingMorning',
]

describe('auto-update state', () => {
  beforeAll(() => initDatabase())
  beforeEach(() => {
    setAutoUpdate(false)
    clearFailure()
    clearPendingMorning()
    setAppState('general.autoUpdateAttempt', 'null')
  })

  it('defaults to off with null records', () => {
    expect(getAutoUpdate()).toBe(false)
    expect(getFailure()).toBeNull()
    expect(getAttempt()).toBeNull()
    expect(getPendingMorning()).toBeNull()
  })

  it('toggles auto-update', () => {
    setAutoUpdate(true)
    expect(getAutoUpdate()).toBe(true)
    setAutoUpdate(false)
    expect(getAutoUpdate()).toBe(false)
  })

  it('increments the failure count for the same version', () => {
    recordFailure('1.103.0', 100)
    recordFailure('1.103.0', 200)
    expect(getFailure()).toEqual({ version: '1.103.0', count: 2, at: 200 })
  })

  it('resets the count for a different (newer) version', () => {
    recordFailure('1.103.0', 100)
    recordFailure('1.103.0', 200)
    recordFailure('1.104.0', 300)
    expect(getFailure()).toEqual({ version: '1.104.0', count: 1, at: 300 })
  })

  it('clearFailure removes the record', () => {
    recordFailure('1.103.0', 100)
    clearFailure()
    expect(getFailure()).toBeNull()
  })

  it('round-trips the attempt', () => {
    const a = { at: 5, from: '1.102.0', to: '1.103.0' }
    recordAttempt(a)
    expect(getAttempt()).toEqual(a)
  })

  it('round-trips pending morning, with and without failed', () => {
    setPendingMorning({ version: '1.103.0', from: '1.102.0', at: 9 })
    expect(getPendingMorning()).toEqual({ version: '1.103.0', from: '1.102.0', at: 9 })
    setPendingMorning({ version: '1.103.0', from: '1.102.0', at: 9, failed: '1.103.0' })
    expect(getPendingMorning()?.failed).toBe('1.103.0')
    clearPendingMorning()
    expect(getPendingMorning()).toBeNull()
  })

  it('reads corrupt values as default or null', () => {
    for (const k of KEYS) setAppState(k, '{not json')
    expect(getAutoUpdate()).toBe(false)
    expect(getFailure()).toBeNull()
    expect(getAttempt()).toBeNull()
    expect(getPendingMorning()).toBeNull()
  })

  it('reads wrong-shaped values as default or null', () => {
    setAppState('general.autoUpdate', 'maybe')
    setAppState('general.autoUpdateFailure', JSON.stringify({ version: 3, count: 'x', at: 1 }))
    setAppState('general.autoUpdateAttempt', JSON.stringify({ at: 'x' }))
    setAppState('general.autoUpdatePendingMorning', JSON.stringify([1]))
    expect(getAutoUpdate()).toBe(false)
    expect(getFailure()).toBeNull()
    expect(getAttempt()).toBeNull()
    expect(getPendingMorning()).toBeNull()
  })

  it('a corrupt failure record restarts the count at 1', () => {
    setAppState('general.autoUpdateFailure', '{oops')
    recordFailure('1.103.0', 50)
    expect(getFailure()).toEqual({ version: '1.103.0', count: 1, at: 50 })
  })
})

describe('attempt restartHeld flag', () => {
  it('round-trips', () => {
    recordAttempt({ at: 1, from: '1.0.0', to: '1.1.0', restartHeld: true })
    expect(getAttempt()).toEqual({ at: 1, from: '1.0.0', to: '1.1.0', restartHeld: true })
    recordAttempt({ at: 1, from: '1.0.0', to: '1.1.0', restartHeld: true, handled: true })
    expect(getAttempt()).toEqual({ at: 1, from: '1.0.0', to: '1.1.0', restartHeld: true, handled: true })
  })
})

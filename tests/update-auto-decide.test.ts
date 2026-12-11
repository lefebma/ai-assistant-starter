import { describe, it, expect } from 'vitest'
import { decideAutoInstall, quietWindowHours, type AutoInstallInput } from '../src/update/auto.js'

const H = 3600_000
// 03:00 in Toronto (EST, UTC-5) on 2026-12-10
const NOW = Date.UTC(2026, 11, 10, 8, 0, 0)

function input(over: Partial<AutoInstallInput> = {}): AutoInstallInput {
  return {
    enabled: true,
    currentVersion: '1.90.0',
    latestVersion: '1.91.0',
    updateAvailable: true,
    publishedAt: NOW - 72 * H,
    manual: false,
    now: NOW,
    timeZone: 'America/Toronto',
    quiet: { start: '22:00', end: '07:00' },
    busy: false,
    restartPending: false,
    lastAttemptAt: null,
    failure: null,
    ...over,
  }
}

function refusal(over: Partial<AutoInstallInput>): string {
  const d = decideAutoInstall(input(over))
  expect(d.install).toBe(false)
  return d.install ? '' : d.reason
}

describe('decideAutoInstall', () => {
  it('installs when every rule is met', () => {
    expect(decideAutoInstall(input())).toEqual({ install: true, version: '1.91.0' })
  })
  it('refuses when the switch is off', () => {
    expect(refusal({ enabled: false })).toContain('off')
  })
  it('refuses when no update is available', () => {
    expect(refusal({ updateAvailable: false })).toContain('no update')
    expect(refusal({ latestVersion: null })).toContain('no update')
  })
  it('refuses outside quiet hours', () => {
    expect(refusal({ now: Date.UTC(2026, 11, 10, 17, 0, 0) })).toContain('not in quiet hours')
  })
  it('refuses with no quiet hours set', () => {
    expect(refusal({ quiet: null })).toContain('no quiet hours')
  })
  it('reads identical start and end as no quiet hours', () => {
    expect(refusal({ quiet: { start: '22:00', end: '22:00' } })).toContain('no quiet hours')
  })
  it('refuses a quiet window under 2 hours', () => {
    expect(refusal({ quiet: { start: '02:30', end: '03:30' } })).toContain('quiet window shorter than 2 hours')
  })
  it('refuses while busy', () => {
    expect(refusal({ busy: true })).toContain('busy')
  })
  it('refuses while a restart is pending', () => {
    expect(refusal({ restartPending: true })).toContain('restart pending')
  })
  it('refuses a release under 48 hours old', () => {
    expect(refusal({ publishedAt: NOW - (48 * H - 60_000) })).toContain('too new')
    expect(decideAutoInstall(input({ publishedAt: NOW - 48 * H })).install).toBe(true)
  })
  it('refuses a release with unknown publish time', () => {
    expect(refusal({ publishedAt: null })).toContain('too new')
  })
  it('refuses a release marked manual', () => {
    expect(refusal({ manual: true })).toContain('manual update')
  })
  it('refuses within 20 hours of the last attempt', () => {
    expect(refusal({ lastAttemptAt: NOW - 19 * H })).toContain('tried recently')
    expect(decideAutoInstall(input({ lastAttemptAt: NOW - 20 * H })).install).toBe(true)
  })
  it('refuses a version that has failed twice', () => {
    expect(refusal({ failure: { version: '1.91.0', count: 2 } })).toContain('failed twice')
  })
  it('lets one failure retry', () => {
    expect(decideAutoInstall(input({ failure: { version: '1.91.0', count: 1 } })).install).toBe(true)
  })
  it('does not carry failures over to a newer version', () => {
    expect(decideAutoInstall(input({ failure: { version: '1.90.5', count: 3 } }))).toEqual({
      install: true,
      version: '1.91.0',
    })
  })
})

describe('quietWindowHours', () => {
  it('handles a window crossing midnight', () => {
    expect(quietWindowHours({ start: '22:00', end: '07:00' })).toBe(9)
  })
  it('handles a same-day window', () => {
    expect(quietWindowHours({ start: '01:00', end: '02:00' })).toBe(1)
  })
  it('is 0 for none', () => {
    expect(quietWindowHours(null)).toBe(0)
  })
})

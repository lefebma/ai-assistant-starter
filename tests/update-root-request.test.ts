import { describe, it, expect } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  requestRootUpdate, readRootUpdateStatus, rootUpdateNotice, planUpdateCommand, bootNoticeFromRoot,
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
    expect(statSync(join(d, 'update-request.json')).mode & 0o077).toBe(0)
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
    expect(planUpdateCommand(true, st('running'))).toEqual({ kind: 'already_running', reply: 'An update is already running.' })
  })
})

describe('boot notice', () => {
  it('stores a timestamp with the restart notice', () => {
    const m: Record<string, string> = {}
    rememberRestartNotice({ chatId: 'c', toVersion: '1.3.0' }, (k, v) => { m[k] = v }, () => 99)
    expect(pendingRestartNotice((k) => m[k] ?? null)?.at).toBe(99)
    // an old notice without a timestamp still reads
    m.restart_notice = JSON.stringify({ chatId: 'c', toVersion: '1.0.0' })
    expect(pendingRestartNotice((k) => m[k] ?? null)?.at).toBeUndefined()
  })
  it('only uses a status newer than the notice', () => {
    expect(bootNoticeFromRoot(100, st('updated', { to: '1.3.0', at: 200 }))).toBe('Updated to v1.3.0.')
    expect(bootNoticeFromRoot(100, st('updated', { to: '1.3.0', at: 50 }))).toBeNull()
    expect(bootNoticeFromRoot(100, st('updated', { to: '1.3.0', at: 100 }))).toBeNull()
    expect(bootNoticeFromRoot(undefined, st('current'))).toBe('Already on the latest version, v1.2.3.')
    expect(bootNoticeFromRoot(100, null)).toBeNull()
    expect(bootNoticeFromRoot(100, st('running', { at: 200 }))).toBeNull()
  })
})

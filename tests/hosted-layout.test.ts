import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  DATA_DIRS,
  LOCKED_ROOT,
  OWNER_FILES,
  onLockedLayout,
  ownerFilePath,
} from '../src/hosted/layout.js'

describe('hosted layout', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'havn-layout-'))
    mkdirSync(join(root, 'owner'))
    writeFileSync(join(root, 'owner', 'PROFILE.md'), 'x')
    symlinkSync('owner/PROFILE.md', join(root, 'PROFILE.md'))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('exposes the agreed constants', () => {
    expect(LOCKED_ROOT).toBe('/opt/havn')
    expect(DATA_DIRS).toContain('owner')
    expect(OWNER_FILES).toEqual(['PROFILE.md', 'PERSONALITY.md', 'CLAUDE.md', 'seed-jobs.json'])
  })

  it('is locked only at /opt/havn owned by root', () => {
    expect(onLockedLayout('/opt/havn', () => ({ uid: 0 }))).toBe(true)
    expect(onLockedLayout('/opt/havn', () => ({ uid: 1000 }))).toBe(false)
    expect(onLockedLayout('/home/havn/havn', () => ({ uid: 0 }))).toBe(false)
    expect(onLockedLayout('/opt/havn', () => { throw new Error('ENOENT') })).toBe(false)
  })

  it('resolves an owner symlink to its target and leaves plain files alone', () => {
    expect(ownerFilePath(join(root, 'PROFILE.md'))).toBe(join(root, 'owner', 'PROFILE.md'))
    expect(ownerFilePath(join(root, 'owner', 'PROFILE.md'))).toBe(join(root, 'owner', 'PROFILE.md'))
    expect(ownerFilePath(join(root, 'missing.md'))).toBe(join(root, 'missing.md'))
  })

  it('resolves absolute symlink targets as given', () => {
    const p = join(root, 'abs.md')
    symlinkSync(join(root, 'owner', 'PROFILE.md'), p)
    expect(ownerFilePath(p)).toBe(join(root, 'owner', 'PROFILE.md'))
  })
})

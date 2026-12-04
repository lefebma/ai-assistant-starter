/**
 * Card #315: the folder scope for the Drive files panel. getParents is faked, so
 * no gog call is made; the walk, the memory and the storage are what is tested.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'

vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  process.env['AGENT_STORE_DIR'] = mkdtempSync(join(tmpdir(), 'drive-scope-store-'))
})

import { DriveFailure, type DriveDeps } from '../src/web/drive.js'

let scope: typeof import('../src/web/drive-scope.js')
const deps = { now: () => Date.now() } as DriveDeps

/** A fake tree: id -> parents. An id missing from it is not found, like Drive. */
function tree(map: Record<string, string[]>) {
  const calls: string[] = []
  const get = vi.fn(async (_account: string, id: string) => {
    calls.push(id)
    if (!(id in map)) throw new DriveFailure('not_found')
    return map[id]!
  })
  return { get, calls }
}

beforeAll(async () => {
  const db = await import('../src/db.js')
  db.initDatabase()
  scope = await import('../src/web/drive-scope.js')
})

beforeEach(() => {
  scope.setScope('a@x.com', [])
  scope.setScope('b@x.com', [])
})

describe('storage', () => {
  it('keeps a choice per account, case-insensitively, and clears it with an empty list', () => {
    scope.setScope('A@x.com', [{ id: 'f1', name: 'One' }])
    expect(scope.getScope('a@x.com')).toEqual([{ id: 'f1', name: 'One' }])
    expect(scope.getScope('b@x.com')).toEqual([])
    scope.setScope('a@x.com', [])
    expect(scope.getScope('a@x.com')).toEqual([])
  })

  it('cleans what a caller sends', () => {
    expect(scope.cleanFolders([{ id: 'a', name: '  Name  ' }, { id: 'a', name: 'dup' }, { id: 'b' }])).toEqual([{ id: 'a', name: 'Name' }, { id: 'b', name: 'b' }])
    expect(scope.cleanFolders([{ id: '-x' }])).toBeNull()
    expect(scope.cleanFolders('no')).toBeNull()
    expect(scope.cleanFolders([null])).toBeNull()
    expect(scope.cleanFolders(Array.from({ length: scope.MAX_SCOPE_FOLDERS + 1 }, (_, i) => ({ id: 'f' + i })))).toBeNull()
    expect(scope.cleanFolders([{ id: 'a', name: 'x'.repeat(500) }])![0]!.name).toHaveLength(200)
  })
})

describe('isWithinScope', () => {
  it('is false with nothing chosen, and never asks Drive', async () => {
    const t = tree({ x: [] })
    expect(await scope.isWithinScope('a@x.com', 'x', deps, t.get)).toBe(false)
    expect(t.calls).toEqual([])
  })

  it('is true for a chosen folder itself without a lookup', async () => {
    scope.setScope('a@x.com', [{ id: 'f1', name: 'One' }])
    const t = tree({})
    expect(await scope.isWithinScope('a@x.com', 'f1', deps, t.get)).toBe(true)
    expect(t.calls).toEqual([])
  })

  it('walks parents up to a chosen folder, then remembers the chain only', async () => {
    scope.setScope('a@x.com', [{ id: 'f1', name: 'One' }])
    // deep has two parents: only the one that leads to f1 is learned.
    const t = tree({ deep: ['mid', 'side'], mid: ['f1'], side: ['elsewhere'], elsewhere: [] })
    expect(await scope.isWithinScope('a@x.com', 'deep', deps, t.get)).toBe(true)
    const before = t.calls.length
    expect(await scope.isWithinScope('a@x.com', 'deep', deps, t.get)).toBe(true)
    expect(await scope.isWithinScope('a@x.com', 'mid', deps, t.get)).toBe(true)
    expect(t.calls.length).toBe(before)
    expect(await scope.isWithinScope('a@x.com', 'side', deps, t.get)).toBe(false)
  })

  it('is false when the parents never reach the choice, or lead nowhere', async () => {
    scope.setScope('a@x.com', [{ id: 'f1', name: 'One' }])
    const t = tree({ a: ['b'], b: ['root'], root: [], lone: [] })
    expect(await scope.isWithinScope('a@x.com', 'a', deps, t.get)).toBe(false)
    expect(await scope.isWithinScope('a@x.com', 'lone', deps, t.get)).toBe(false)
  })

  it('treats a missing id as outside, and passes other failures on', async () => {
    scope.setScope('a@x.com', [{ id: 'f1', name: 'One' }])
    expect(await scope.isWithinScope('a@x.com', 'ghost', deps, tree({}).get)).toBe(false)
    const down = vi.fn(async () => { throw new DriveFailure('unavailable') })
    await expect(scope.isWithinScope('a@x.com', 'x', deps, down)).rejects.toMatchObject({ code: 'unavailable' })
  })

  it('stops on a cycle and past the depth cap', async () => {
    scope.setScope('a@x.com', [{ id: 'f1', name: 'One' }])
    const cyc = tree({ a: ['b'], b: ['a'] })
    expect(await scope.isWithinScope('a@x.com', 'a', deps, cyc.get)).toBe(false)
    const long: Record<string, string[]> = {}
    for (let i = 0; i < 40; i++) long['n' + i] = ['n' + (i + 1)]
    long['n40'] = ['f1']
    const t = tree(long)
    expect(await scope.isWithinScope('a@x.com', 'n0', deps, t.get)).toBe(false)
    expect(t.calls.length).toBeLessThanOrEqual(25)
  })

  it('does not carry one account memory to another, and forgets when the choice changes', async () => {
    scope.setScope('a@x.com', [{ id: 'f1', name: 'One' }])
    scope.setScope('b@x.com', [{ id: 'f1', name: 'One' }])
    const t = tree({ kid: ['f1'] })
    await scope.isWithinScope('a@x.com', 'kid', deps, t.get)
    const n = t.calls.length
    await scope.isWithinScope('b@x.com', 'kid', deps, t.get)
    expect(t.calls.length).toBe(n + 1)
    scope.setScope('a@x.com', [{ id: 'f2', name: 'Two' }])
    expect(await scope.isWithinScope('a@x.com', 'kid', deps, t.get)).toBe(false)
  })

  it('forgets an entry after its time is up', async () => {
    scope.setScope('a@x.com', [{ id: 'f1', name: 'One' }])
    let now = 1_000_000
    const d = { now: () => now } as DriveDeps
    const t = tree({ kid: ['f1'] })
    await scope.isWithinScope('a@x.com', 'kid', d, t.get)
    now += 6 * 60_000
    await scope.isWithinScope('a@x.com', 'kid', d, t.get)
    expect(t.calls).toEqual(['kid', 'kid'])
  })
})

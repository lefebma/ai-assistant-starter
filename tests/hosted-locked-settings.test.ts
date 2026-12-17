import { describe, expect, it, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { delimiter, resolve } from 'node:path'
import { rolesFile, PROJECT_ROOT } from '../src/config.js'
import { setUpGogShim } from '../src/connect/instance.js'
import { resolveGogBin, setGogShim } from '../src/infra/gog-bin.js'
import { spawnClaude, spawnClaudeFencedAsync } from '../src/infra/claude-auth.js'
import { launchChrome } from '../src/browser.js'

describe('locked layout settings', () => {
  it('rolesFile follows the layout', () => {
    expect(rolesFile(true)).toBe('/etc/havn/roles.json')
    expect(rolesFile(false)).toBe(resolve(PROJECT_ROOT, 'roles.json'))
  })

  // The skills tell the assistant to type plain `gog`. With PATH left alone that
  // found the real gog, which holds no relay token: a Gmail account connected
  // with /connect could not be read on any locked box (1.92.0 to 1.107.2).
  // /opt/havn/bin is root-owned and holds only the wrapper, unlike the
  // havn-writable store/connect-bin, which stays off PATH.
  it('uses the root-owned gog, first on PATH, without installing anything', () => {
    const pathBefore = process.env.PATH
    const install = vi.fn()
    try {
      process.env.PATH = ['/usr/local/bin', '/opt/havn/bin', '/usr/bin'].join(delimiter)
      expect(setUpGogShim({ locked: true, exists: (p) => p === '/opt/havn/bin/gog', install })).toBe(true)
      expect(install).not.toHaveBeenCalled()
      expect(resolveGogBin({})).toBe('/opt/havn/bin/gog')
      expect(process.env.PATH).toBe(['/opt/havn/bin', '/usr/local/bin', '/usr/bin'].join(delimiter))
      setUpGogShim({ locked: true, exists: (p) => p === '/opt/havn/bin/gog', install })
      expect(process.env.PATH).toBe(['/opt/havn/bin', '/usr/local/bin', '/usr/bin'].join(delimiter))
    } finally {
      process.env.PATH = pathBefore
      setGogShim(undefined)
    }
  })

  // /opt/havn/bin is first on PATH, and havn-root installs a release's bin/ there
  // as code. A bin/ in the repo would put its files ahead of /usr/bin.
  it('the repo has no top-level bin/ that would land on PATH', () => {
    expect(existsSync(resolve(PROJECT_ROOT, 'bin'))).toBe(false)
  })

  it('leaves PATH alone when the root-owned gog is missing', () => {
    const pathBefore = process.env.PATH
    setUpGogShim({ locked: true, exists: () => false, install: vi.fn() })
    expect(process.env.PATH).toBe(pathBefore)
  })

  it('does not set a shim when the root-owned gog is missing', () => {
    const install = vi.fn()
    expect(setUpGogShim({ locked: true, exists: () => false, install })).toBe(false)
    expect(install).not.toHaveBeenCalled()
  })

  it('runs the auth check directly when there is no cgroup', async () => {
    const out = await spawnClaudeFencedAsync('/nonexistent/claude-bin', ['auth', 'status', '--json'])
    expect(out).toBeNull()
  })

  it('refuses to launch Chrome on a locked box', () => {
    expect(launchChrome({ locked: true })).toEqual({ ok: false, error: 'The browser is not available on a hosted box.' })
  })
})

describe('fenced auth check argv', () => {
  it('async: runs through the join helper with a 20 s timeout', async () => {
    const calls: unknown[][] = []
    const exec = ((...a: unknown[]) => { calls.push(a); (a[3] as (e: null, o: string) => void)(null, '{"loggedIn":true}') }) as never
    const out = await spawnClaudeFencedAsync('/c/claude', ['auth', 'status', '--json'], '/sys/fs/cgroup/havn-tools', '/opt/havn/bin/egress-join', exec)
    expect(out).toBe('{"loggedIn":true}')
    expect(calls[0][0]).toBe('/bin/sh')
    expect(calls[0][1]).toEqual(['-c', '"$0" && exec "$@"', '/opt/havn/bin/egress-join', '/c/claude', 'auth', 'status', '--json'])
    expect((calls[0][2] as { timeout: number }).timeout).toBe(20_000)
  })

  it('async: with no cgroup the command runs directly', async () => {
    const calls: unknown[][] = []
    const exec = ((...a: unknown[]) => { calls.push(a); (a[3] as (e: null, o: string) => void)(null, 'x') }) as never
    await spawnClaudeFencedAsync('/c/claude', ['auth', 'status', '--json'], '', '', exec)
    expect(calls[0].slice(0, 2)).toEqual(['/c/claude', ['auth', 'status', '--json']])
  })

  it('sync spawnClaude (selftest CLI, setup wizard, setup web) is fenced only when locked', () => {
    const calls: unknown[][] = []
    const spawn = ((...a: unknown[]) => { calls.push(a); return { stdout: 'ok' } }) as never
    spawnClaude('/c/claude', ['auth', 'status', '--json'], true, '/sys/fs/cgroup/havn-tools', '/opt/havn/bin/egress-join', spawn)
    expect(calls[0][0]).toBe('/bin/sh')
    expect(calls[0][1]).toEqual(['-c', '"$0" && exec "$@"', '/opt/havn/bin/egress-join', '/c/claude', 'auth', 'status', '--json'])
    expect((calls[0][2] as { timeout: number }).timeout).toBe(20_000)
    spawnClaude('/c/claude', ['auth'], false, '/sys/fs/cgroup/havn-tools', '/opt/havn/bin/egress-join', spawn)
    expect(calls[1].slice(0, 2)).toEqual(['/c/claude', ['auth']])
  })
})

describe('the sign-in check and the fence (PR #294 review)', () => {
  it('uses the tools cgroup only while EGRESS=enforce: with the fence off a process in it has no way out', async () => {
    const { fenceCgroup } = await import('../src/infra/claude-auth.js')
    expect(fenceCgroup('enforce', '/sys/fs/cgroup/havn-tools')).toBe('/sys/fs/cgroup/havn-tools')
    expect(fenceCgroup('off', '/sys/fs/cgroup/havn-tools')).toBe('')
    expect(fenceCgroup('enforce', '')).toBe('')
  })
})

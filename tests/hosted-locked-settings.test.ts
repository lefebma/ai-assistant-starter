import { describe, expect, it, vi } from 'vitest'
import { resolve } from 'node:path'
import { rolesFile, PROJECT_ROOT } from '../src/config.js'
import { setUpGogShim } from '../src/connect/instance.js'
import { resolveGogBin, setGogShim } from '../src/infra/gog-bin.js'
import { spawnClaudeFencedAsync } from '../src/infra/claude-auth.js'
import { launchChrome } from '../src/browser.js'

describe('locked layout settings', () => {
  it('rolesFile follows the layout', () => {
    expect(rolesFile(true)).toBe('/etc/havn/roles.json')
    expect(rolesFile(false)).toBe(resolve(PROJECT_ROOT, 'roles.json'))
  })

  it('uses the root-owned gog without installing anything or touching PATH', () => {
    const pathBefore = process.env.PATH
    const install = vi.fn()
    try {
      expect(setUpGogShim({ locked: true, exists: (p) => p === '/opt/havn/bin/gog', install })).toBe(true)
      expect(install).not.toHaveBeenCalled()
      expect(resolveGogBin({})).toBe('/opt/havn/bin/gog')
      expect(process.env.PATH).toBe(pathBefore)
    } finally {
      setGogShim(undefined)
    }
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

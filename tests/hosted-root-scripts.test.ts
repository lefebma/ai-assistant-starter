/**
 * Card #308, Task 11: the scripts root runs on a box (enable-setup,
 * enable-teams) refuse a tree the assistant can write, and on the locked
 * layout never touch a havn-owned path as root. Every side effect goes
 * through injected deps, which record what they were asked to do.
 */
import { describe, expect, it } from 'vitest'
import { assertRootOwnedTree, WRITABLE_TREE } from '../scripts/hosted/egress-helper.js'
import { enableSetup, type SetupDeps } from '../scripts/hosted/enable-setup.js'
import { enableTeams, type TeamsDeps } from '../scripts/hosted/enable-teams.js'
import { HAVN_ENV_FILE, LOCKED_ROOT } from '../src/hosted/layout.js'
import { ROOT_TOOL } from '../src/deploy/setup-edge.js'

const dirStat = (uid: number, mode: number, link = false) => () => ({ uid, mode: 0o040000 | mode, isSymbolicLink: () => link })

describe('assertRootOwnedTree', () => {
  it('throws for a tree owned by havn (uid 1000)', () => {
    expect(() => assertRootOwnedTree('/home/havn/havn', dirStat(1000, 0o755), () => 0)).toThrow(WRITABLE_TREE)
  })

  it('throws for a root-owned tree that is group or other writable', () => {
    expect(() => assertRootOwnedTree('/opt/havn', dirStat(0, 0o775), () => 0)).toThrow(WRITABLE_TREE)
    expect(() => assertRootOwnedTree('/opt/havn', dirStat(0, 0o757), () => 0)).toThrow(WRITABLE_TREE)
  })

  it('checks dist as well as the folder itself, and refuses a link or a missing dist', () => {
    const only = (bad: string) => (p: string) => (p === bad ? dirStat(1000, 0o755)() : dirStat(0, 0o755)())
    expect(() => assertRootOwnedTree('/opt/havn', only('/opt/havn/dist'), () => 0)).toThrow(WRITABLE_TREE)
    expect(() => assertRootOwnedTree('/opt/havn', dirStat(0, 0o755, true), () => 0)).toThrow(WRITABLE_TREE)
    const missing = (p: string) => {
      if (p.endsWith('/dist')) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return dirStat(0, 0o755)()
    }
    expect(() => assertRootOwnedTree('/opt/havn', missing, () => 0)).toThrow(WRITABLE_TREE)
  })

  it('passes for root 0755, and when the caller is not root', () => {
    expect(() => assertRootOwnedTree('/opt/havn', dirStat(0, 0o755), () => 0)).not.toThrow()
    expect(() => assertRootOwnedTree('/home/havn/havn', dirStat(1000, 0o777), () => 1000)).not.toThrow()
    expect(() => assertRootOwnedTree('/home/havn/havn', dirStat(1000, 0o777), () => undefined)).not.toThrow()
  })

  it('says exactly what to do', () => {
    expect(WRITABLE_TREE).toBe('This box still runs from a folder the assistant can write. Run sudo havn-move-to-opt first.')
  })
})

/** Every side effect, in order, as text: `<kind> <path or command line>`. */
function recorder() {
  const ops: string[] = []
  const errors: string[] = []
  const logs: string[] = []
  return { ops, errors, logs }
}

function setupDeps(locked: boolean, over: Partial<SetupDeps> = {}) {
  const r = recorder()
  const root = locked ? LOCKED_ROOT : '/home/havn/havn'
  const deps: SetupDeps = {
    uid: () => 0,
    root,
    locked,
    treeStat: locked ? dirStat(0, 0o755) : dirStat(1000, 0o755),
    run: (cmd, args) => { r.ops.push(`run ${[cmd, ...args].join(' ')}`) },
    output: (cmd, args, cwd) => { r.ops.push(`output ${[cmd, ...args].join(' ')} (cwd ${cwd})`); return 'https://box.example/setup#t=abc\n' },
    installed: () => true,
    exists: (p) => { r.ops.push(`exists ${p}`); return false },
    mkdirp: (p) => { r.ops.push(`mkdir ${p}`) },
    write: (p) => { r.ops.push(`write ${p}`) },
    havnDataDir: (p) => { r.ops.push(`datadir ${p}`) },
    caddyVersion: () => 'v2.7.6',
    log: (m) => { r.logs.push(m) },
    error: (m) => { r.errors.push(m) },
    ...over,
  }
  return { deps, ...r }
}

/** The path or program each op works on, and every argument it passes. */
const touched = (ops: string[]) => ops.flatMap((o) => o.split(' ').slice(1))

describe('enable-setup', () => {
  it('on the locked layout never calls chown, mkdir or rm on a path under /home/havn', () => {
    const s = setupDeps(true)
    expect(enableSetup(['box.example'], s.deps)).toBe(0)
    expect(s.errors).toEqual([])
    for (const o of s.ops) {
      if (/^(run chown|run rm|mkdir|datadir|write) /.test(o) || /^run runuser .* rm /.test(o)) expect(o, o).not.toMatch(/\/home\/havn/)
    }
    // Not even as an argument to anything else, run as root or as havn.
    for (const t of touched(s.ops)) expect(t).not.toMatch(/^\/home\/havn\/havn/)
    // The setup check reads root's env file, not a link in the tree.
    expect(s.ops).toContain(`exists ${HAVN_ENV_FILE}`)
    // logs/ is made like provision makes data folders (fd-based ownership), not chowned by path.
    expect(s.ops).toContain(`datadir ${LOCKED_ROOT}/logs`)
    expect(s.ops.filter((o) => o.startsWith('run chown'))).toEqual(['run chown caddy:caddy /var/log/caddy'])
    // The marker in havn's store/ is removed as havn, never by root.
    expect(s.ops).toContain(`run runuser -u havn -- rm -f -- ${LOCKED_ROOT}/store/setup-finished`)
    expect(s.ops.some((o) => /^run (rm|chown havn)/.test(o))).toBe(false)
    // Units name /opt/havn; the link is issued as havn from /opt/havn.
    expect(s.ops).toContain(`output runuser -u havn -- /usr/bin/node --import ${LOCKED_ROOT}/dist/src/hosted/node-paths.js ${LOCKED_ROOT}/dist/scripts/setup-web.js --issue-link box.example (cwd ${LOCKED_ROOT})`)
    expect(s.logs.join('\n')).toContain('https://box.example/setup#t=abc')
  })

  it('refuses to run from a tree the assistant can write, before it does anything', () => {
    const s = setupDeps(false)
    expect(enableSetup(['box.example'], s.deps)).toBe(1)
    expect(s.errors.join('\n')).toContain(WRITABLE_TREE)
    expect(s.ops).toEqual([])
  })

  it('refuses a root-owned tree that is not /opt/havn, which would still write into /home/havn/havn', () => {
    const s = setupDeps(false, { treeStat: dirStat(0, 0o755) })
    expect(enableSetup(['box.example'], s.deps)).toBe(1)
    expect(s.errors.join('\n')).toContain('Run this from /opt/havn')
    expect(s.ops).toEqual([])
  })

  it('refuses a box that is already set up (havn.env exists)', () => {
    const s = setupDeps(true, { exists: (p) => p === HAVN_ENV_FILE })
    expect(enableSetup(['box.example'], s.deps)).toBe(1)
    expect(s.errors.join('\n')).toMatch(/already set up/)
    expect(s.ops.filter((o) => !o.startsWith('exists'))).toEqual([])
  })

  it('needs root and a valid hostname', () => {
    expect(enableSetup(['box.example'], setupDeps(true, { uid: () => 1000 }).deps)).toBe(1)
    expect(enableSetup(['bad_host'], setupDeps(true).deps)).toBe(1)
  })
})

function teamsDeps(locked: boolean, env: string | null, over: Partial<TeamsDeps> = {}) {
  const r = recorder()
  const reads: string[] = []
  const envSets: string[][] = []
  const deps: TeamsDeps = {
    uid: () => 0,
    root: locked ? LOCKED_ROOT : '/home/havn/havn',
    locked,
    treeStat: locked ? dirStat(0, 0o755) : dirStat(1000, 0o755),
    run: (cmd, args) => { r.ops.push(`run ${[cmd, ...args].join(' ')}`) },
    installed: () => true,
    caddyVersion: () => 'v2.7.6',
    mkdirp: (p) => { r.ops.push(`mkdir ${p}`) },
    write: (p) => { r.ops.push(`write ${p}`) },
    readFile: (p) => {
      reads.push(p)
      if (env === null) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return env
    },
    envSet: (lines) => { envSets.push(lines); r.ops.push(`run /usr/bin/node ${ROOT_TOOL} env-set`); return true },
    token: () => 'f'.repeat(64),
    log: (m) => { r.logs.push(m) },
    error: (m) => { r.errors.push(m) },
    ...over,
  }
  return { deps, reads, envSets, ...r }
}

describe('enable-teams', () => {
  it('on the locked layout sets its keys with `havn-root.mjs env-set` and never touches /home/havn', () => {
    const t = teamsDeps(true, 'TELEGRAM_BOT_TOKEN=1:a\n')
    expect(enableTeams(['box.example', '--voice'], t.deps)).toBe(0)
    expect(t.errors).toEqual([])
    expect(t.envSets).toEqual([[`HTTP_BEARER_TOKEN=${'f'.repeat(64)}`], ['PUBLIC_HOSTNAME=box.example']])
    expect(t.ops).toContain(`run /usr/bin/node ${ROOT_TOOL} env-set`)
    // Root reads only its own env file, and writes no env file at all.
    expect(t.reads).toEqual([HAVN_ENV_FILE])
    for (const o of t.ops) expect(o, o).not.toMatch(/\/home\/havn|\.env\b/)
    for (const t2 of touched(t.ops)) expect(t2).not.toMatch(/^\/home\/havn/)
    // Never prints the token.
    expect([...t.logs, ...t.errors].join('\n')).not.toContain('f'.repeat(64))
  })

  it('keeps an existing box token, and sets only the hostname', () => {
    const t = teamsDeps(true, 'HTTP_BEARER_TOKEN=keep\n')
    expect(enableTeams(['box.example', '--web'], t.deps)).toBe(0)
    expect(t.envSets).toEqual([['PUBLIC_HOSTNAME=box.example']])
  })

  it('stops before the edge when the root tool refuses the settings', () => {
    const t = teamsDeps(true, 'TELEGRAM_BOT_TOKEN=1:a\n', { envSet: () => false })
    expect(enableTeams(['box.example'], t.deps)).toBe(1)
    expect(t.ops.some((o) => o.includes('Caddyfile'))).toBe(false)
  })

  it('stops when havn.env is missing (the box is not set up yet)', () => {
    const t = teamsDeps(true, null)
    expect(enableTeams(['box.example'], t.deps)).toBe(1)
    expect(t.errors.join('\n')).toContain(HAVN_ENV_FILE)
    expect(t.envSets).toEqual([])
  })

  it('refuses a root-owned tree that is not /opt/havn, which would still write havn\'s .env', () => {
    const t = teamsDeps(false, 'X=1\n', { treeStat: dirStat(0, 0o755) })
    expect(enableTeams(['box.example', '--voice'], t.deps)).toBe(1)
    expect(t.errors.join('\n')).toContain('Run this from /opt/havn')
    expect(t.ops).toEqual([])
    expect(t.reads).toEqual([])
  })

  it('refuses to run from a tree the assistant can write, before it does anything', () => {
    const t = teamsDeps(false, 'X=1\n')
    expect(enableTeams(['box.example'], t.deps)).toBe(1)
    expect(t.errors.join('\n')).toContain(WRITABLE_TREE)
    expect(t.ops).toEqual([])
    expect(t.reads).toEqual([])
  })
})

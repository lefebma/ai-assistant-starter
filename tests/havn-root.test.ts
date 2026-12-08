/**
 * Card #308, Task 8: the root tool that installs releases on a locked box.
 *
 * Everything runs against mkdtemp trees with fake deps: `run` stands in for
 * runuser, npm, systemctl and pkill (tar is real, so extraction is real),
 * `fetch` serves the release assets, and the clock is fake so the health
 * check runs instantly.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  accessSync, chmodSync, constants as fsConstants, cpSync, existsSync, fstatSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { gzipSync } from 'node:zlib'
import { dirname, join, relative, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as root from '../deploy/root/havn-root.mjs'
import { DATA_DIRS, HAVN_ENV_FILE, LOCKED_ROOT, OWNER_FILES, UPDATE_REQUEST_NAME, UPDATE_STATUS_FILE } from '../src/hosted/layout.js'
import { readRootUpdateStatus } from '../src/update/root-request.js'
import { renderPlaywrightMcp } from '../src/setup/mcp-config.js'
import { renderEnv } from '../src/setup/finalize.js'
import type { Answers } from '../src/setup/plan.js'

const REPO = join(__dirname, '..')
const dirs: string[] = []
function tmp(prefix = 'havn-root-'): string {
  const d = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(d)
  return d
}
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

// havn-root.mjs is the Linux box's root tool (uids, modes, links, tar); it never runs on Windows.
const WIN = process.platform === 'win32'
const ME = WIN ? { uid: -1, gid: -1 } : { uid: process.getuid!(), gid: process.getgid!() }
/** GNU cp, as on the box, when this machine has it (coreutils). */
const GNU_CP = ['/usr/bin/cp', '/opt/homebrew/bin/gcp', '/usr/local/bin/gcp'].find((p) => {
  try { return spawnSync(p, ['--version'], { encoding: 'utf-8' }).stdout.includes('GNU') } catch { return false }
})
const GNU_TAR = spawnSync('tar', ['--version'], { encoding: 'utf-8' }).stdout?.includes('GNU') ?? false

// ---------- a release tarball and a box ----------

interface ReleaseOpts {
  version: string
  /** Extra entries inside havn-src/, created after the base files. */
  extra?: (src: string) => void
}

function makeRelease(opts: ReleaseOpts): { tar: Buffer; sha: string } {
  const work = tmp('havn-rel-')
  const src = join(work, 'havn-src')
  mkdirSync(join(src, 'src'), { recursive: true })
  mkdirSync(join(src, 'deploy', 'root'), { recursive: true })
  mkdirSync(join(src, 'tests'), { recursive: true })
  writeFileSync(join(src, 'VERSION'), `${opts.version}\n`)
  writeFileSync(join(src, 'package.json'), JSON.stringify({ name: 'x', type: 'module' }))
  writeFileSync(join(src, 'src', 'index.ts'), `// v${opts.version}\n`)
  writeFileSync(join(src, 'tests', 'a.test.ts'), '// not code\n')
  writeFileSync(join(src, 'CLAUDE.md'), '# repo dev notes, not the owner file\n')
  writeFileSync(join(src, 'deploy', 'root', 'gog'), readFileSync(join(REPO, 'deploy', 'root', 'gog')))
  opts.extra?.(src)
  const out = join(work, 'havn-src.tar.gz')
  execFileSync('tar', ['-czf', out, '-C', work, 'havn-src'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  const tar = readFileSync(out)
  return { tar, sha: createHash('sha256').update(tar).digest('hex') }
}

function makeBox(version = '1.92.0'): string {
  const box = tmp('havn-box-')
  mkdirSync(join(box, 'dist', 'src'), { recursive: true })
  mkdirSync(join(box, 'node_modules', 'old'), { recursive: true })
  writeFileSync(join(box, 'VERSION'), `${version}\n`)
  writeFileSync(join(box, 'package.json'), JSON.stringify({ name: 'x', type: 'module' }))
  writeFileSync(join(box, 'dist', 'src', 'index.js'), `// v${version}\n`)
  for (const d of DATA_DIRS) mkdirSync(join(box, d), { recursive: true })
  writeFileSync(join(box, 'store', 'keep.db'), 'data')
  writeFileSync(join(box, 'owner', 'PROFILE.md'), '# me\n')
  symlinkSync('owner/PROFILE.md', join(box, 'PROFILE.md'))
  return box
}

const TAR_URL = 'https://github.com/lefebma/ai-assistant-starter/releases/latest/download/havn-src.tar.gz'
const SHA_URL = `${TAR_URL}.sha256`

interface Scenario {
  release: { tar: Buffer; sha: string }
  /** Override what the .sha256 asset says. */
  shaText?: string
  /** HTTP status for the tarball. */
  tarStatus?: number
  /** is-active answer at this many ms after restart number n (1 = into the new version). */
  activeAt?: (msSinceRestart: number, n: number) => boolean
  /** Runs inside the stage after the fake `npm ci`. */
  afterInstall?: (dir: string) => void
}

interface Harness {
  deps: Record<string, unknown>
  calls: Array<{ file: string; args: string[]; cwd?: string; env?: Record<string, string> }>
  chowns: string[]
  restores: number
  statusAtFetch?: string
  signals: ReturnType<typeof fakeSignals>
  box: string
  paths: Record<string, string>
}

/** A stand-in for /proc: pid -> { start, uid }. Our own process is always there, as root. */
function fakeProc(table: Record<number, { start: string; uid: number }> = {}, boot = 'boot-1') {
  return {
    table,
    boot,
    bootId() { return this.boot },
    startTime(pid: number) { return pid === process.pid ? 'self-start' : (this.table[pid]?.start ?? null) },
    ownerUid(pid: number) { return pid === process.pid ? 0 : (this.table[pid]?.uid ?? null) },
  }
}

/** recover()'s deps for a box and a scratch system folder. */
function recoverDeps(box: string, sys: string, extra: Record<string, unknown> = {}) {
  return {
    paths: { root: box, backups: join(sys, 'backups'), staging: join(sys, 'staging'), status: join(sys, 'status.json'), lock: join(sys, 'run', 'lock') },
    chown: () => {}, log: () => {}, proc: fakeProc(), now: () => 5,
    ...extra,
  }
}

function fakeSignals() {
  const handlers = new Map<string, Array<() => void>>()
  return {
    handlers,
    on(sig: string, fn: () => void) { handlers.set(sig, [...(handlers.get(sig) ?? []), fn]) },
    off(sig: string, fn: () => void) { handlers.set(sig, (handlers.get(sig) ?? []).filter((f) => f !== fn)) },
    emit(sig: string) { for (const f of handlers.get(sig) ?? []) f() },
    count() { return [...handlers.values()].reduce((n, a) => n + a.length, 0) },
  }
}

function harness(s: Scenario, box = makeBox()): Harness {
  const base = tmp('havn-sys-')
  const paths = {
    root: box,
    staging: join(base, 'var-lib-havn-update'),
    backups: join(base, 'var-backups-havn'),
    status: join(base, 'run-havn-update', 'status.json'),
    lock: join(base, 'run-havn-update', 'lock'),
    request: join(box, 'store', 'update-request.json'),
    setupEnv: join(box, 'store', 'setup-env'),
    envFile: join(base, 'etc-havn', 'havn.env'),
    // Root-side files an update refreshes: never the real ones in a test.
    tool: join(base, 'usr-local-lib-havn', 'havn-root.mjs'),
    units: join(base, 'etc-systemd-system'),
    etc: join(base, 'etc-havn'),
  }
  let clock = 1_800_000_000_000
  let restartAt = -1
  let restarts = 0
  const h: Harness = { deps: {}, calls: [], chowns: [], restores: 0, box, paths, signals: fakeSignals() }
  const run = async (file: string, args: string[], opts: { cwd?: string; env?: Record<string, string> } = {}) => {
    h.calls.push({ file, args, cwd: opts.cwd, env: opts.env })
    const ok = { code: 0, stdout: '', stderr: '' }
    if (file === 'pkill') return ok
    if (file === 'pgrep') return { code: 1, stdout: '', stderr: '' }
    if (file === 'systemctl') {
      if (args[0] === 'restart') { restartAt = clock; restarts++; return ok }
      if (args[0] === 'is-active') {
        const up = (s.activeAt ?? (() => true))(clock - restartAt, restarts)
        return up ? { code: 0, stdout: 'active\n', stderr: '' } : { code: 3, stdout: 'failed\n', stderr: '' }
      }
      return ok
    }
    if (file === 'runuser') {
      const dash = args.indexOf('--')
      let cmd = args.slice(dash + 1)
      if (cmd[0] === '/usr/bin/env') {
        cmd = cmd.slice(1)
        if (cmd[0] === '-i') cmd = cmd.slice(1)
        while (cmd.length && /^[A-Z_]+=/.test(cmd[0])) cmd = cmd.slice(1)
      }
      if (cmd[0] === 'tar') {
        const r = spawnSync('tar', cmd.slice(1), { cwd: opts.cwd })
        return { code: r.status ?? 1, stdout: '', stderr: String(r.stderr) }
      }
      if (cmd[0] === 'npm' && cmd[1] === 'ci') {
        mkdirSync(join(opts.cwd!, 'node_modules', 'newdep'), { recursive: true })
        writeFileSync(join(opts.cwd!, 'node_modules', 'newdep', 'index.js'), '// new\n')
        s.afterInstall?.(opts.cwd!)
        return ok
      }
      if (cmd[0] === '/usr/bin/node' && cmd[1] === join('dist', 'scripts', 'render-mcp.js')) {
        writeFileSync(join(cmd[2], '.mcp.json'), renderPlaywrightMcp(cmd[3], '/usr/bin/node'))
        return ok
      }
      if (cmd[0] === 'npm' && cmd[1] === 'run' && cmd[2] === 'build') {
        mkdirSync(join(opts.cwd!, 'dist', 'scripts'), { recursive: true })
        mkdirSync(join(opts.cwd!, 'dist', 'src'), { recursive: true })
        writeFileSync(join(opts.cwd!, 'dist', 'scripts', 'post-update.js'), '// post\n')
        writeFileSync(join(opts.cwd!, 'dist', 'src', 'index.js'), `// built ${readFileSync(join(opts.cwd!, 'VERSION'), 'utf-8').trim()}\n`)
        return ok
      }
      return ok
    }
    return ok
  }
  const fetchFake = async (url: string) => {
    h.statusAtFetch ??= existsSync(paths.status) ? JSON.parse(readFileSync(paths.status, 'utf-8')).state : 'none'
    if (url === TAR_URL) {
      const st = s.tarStatus ?? 200
      return st === 200 ? new Response(new Uint8Array(s.release.tar)) : new Response('Not Found', { status: st })
    }
    if (url === SHA_URL) return new Response(s.shaText ?? `${s.release.sha}  havn-src.tar.gz\n`)
    return new Response('Not Found', { status: 404 })
  }
  const realRestore = root.restore
  h.deps = {
    paths,
    run,
    fetch: fetchFake,
    now: () => clock,
    sleep: async (ms: number) => { clock += ms },
    chown: (p: string) => { h.chowns.push(p) },
    lookup: () => ME,
    log: () => {},
    restore: (target: string, backup: string, deps: unknown) => { h.restores++; return realRestore(target, backup, deps) },
    signals: h.signals,
    proc: fakeProc(),
  }
  return h
}

function request(h: Harness, body: unknown = { want: 'latest', at: Date.now() }): void {
  writeFileSync(h.paths.request, typeof body === 'string' ? body : JSON.stringify(body))
}

function status(h: Harness) {
  return JSON.parse(readFileSync(h.paths.status, 'utf-8'))
}

function snapshot(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    for (const e of readdirSync(d).sort()) {
      const p = join(d, e)
      const st = lstatSync(p)
      const rel = relative(dir, p)
      if (st.isSymbolicLink()) out.push(`${rel} -> ${readlinkSync(p)}`)
      else if (st.isDirectory()) { out.push(`${rel}/`); walk(p) }
      else out.push(`${rel} ${readFileSync(p, 'utf-8')}`)
    }
  }
  walk(dir)
  return out
}

/**
 * Every env key name the app reads, found the same way ENV_ALLOW was built:
 * process.env.X, env.X / env['X'], readEnvFile(['X']), getSecret('X') and the
 * read/pick/lookup/fromEnv helpers, secret-shaped string literals, the setup
 * renderer's KEY= lines, and .env.example.
 */
function scanEnvKeys(): Set<string> {
  const K = '([A-Z][A-Z0-9_]*)'
  const pats = [
    new RegExp(`process\\.env\\.${K}`, 'g'),
    new RegExp(`process\\.env\\[['"]${K}['"]\\]`, 'g'),
    new RegExp(`\\benv(?:\\.|\\[['"])${K}`, 'g'),
    new RegExp(`\\b(?:getSecret|read|fromEnv|lookup|pick|env)\\(['"]${K}['"]`, 'g'),
    /['"]([A-Z][A-Z0-9_]*_(?:API_KEY|TOKEN|SECRET))['"]/g,
  ]
  const keys = new Set<string>()
  const scan = (p: string) => {
    const t = readFileSync(p, 'utf-8')
    for (const r of pats) for (const m of t.matchAll(r)) keys.add(m[1])
    for (const m of t.matchAll(/readEnvFile\(\[([^\]]*)\]/g)) for (const k of m[1].matchAll(/['"]([A-Z][A-Z0-9_]*)['"]/g)) keys.add(k[1])
    if (p.includes(`${sep}src${sep}setup${sep}`)) for (const m of t.matchAll(/['"`]#?\s?([A-Z][A-Z0-9_]*)=/g)) keys.add(m[1])
  }
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      if (statSync(p).isDirectory()) walk(p)
      else if (p.endsWith('.ts')) scan(p)
    }
  }
  walk(join(REPO, 'src'))
  walk(join(REPO, 'scripts'))
  for (const m of readFileSync(join(REPO, '.env.example'), 'utf-8').matchAll(/^#?\s?([A-Z][A-Z0-9_]*)=/gm)) keys.add(m[1])
  return keys
}

/**
 * Keys a program the app starts reads from the bot's environment, which the
 * source scan cannot see. Each must be allowed (or never) by choice, like a
 * scanned key; add one here when a tool starts reading another.
 */
const EXTERNAL_ENV_KEYS = ['GOG_KEYRING_PASSWORD']

// ---------- pure pieces ----------

describe.skipIf(WIN)('filterEnv', () => {
  it('keeps plain keys and drops code-running ones, comments and junk', () => {
    expect(root.filterEnv('NODE_OPTIONS=--require x\nTIMEZONE=UTC\nGOG_BIN=/tmp/x\nLD_PRELOAD=y\n# c\n')).toBe('TIMEZONE=UTC\n')
  })
  it('drops PATH, HOME, lower case, export lines and lines without =', () => {
    expect(root.filterEnv('PATH=/x\nHOME=/y\nlower=1\nexport A=1\nnoequals\n B=2\nTIMEZONE=a=b\r\n')).toBe('TIMEZONE=a=b\n')
  })
  it('keeps only allowed keys: unknown keys and every ENV_NEVER key are dropped', () => {
    const planted = ['HAVN_GOG_REAL=/opt/havn/store/x', 'GIT_SSH_COMMAND=sh', 'GIT_CONFIG_GLOBAL=/tmp/g', 'NODE_PATH=/x', 'BASH_ENV=/x',
      'HTTPS_PROXY=http://x', 'EGRESS_CGROUP=/', 'EGRESS=off', 'CLAUDE_CONFIG_DIR=/x', 'XDG_CONFIG_HOME=/x', 'TMPDIR=/x', 'SSL_CERT_FILE=/x',
      'PYTHONPATH=/x', 'NPM_CONFIG_PREFIX=/x', 'ANTHROPIC_BASE_URL=http://x', 'SOMETHING_NEW=1']
    expect(root.filterEnv(`${planted.join('\n')}\nTELEGRAM_BOT_TOKEN=t\nIMAP_PASSWORD_ME=p\nIMAP_PASSWORD_=x\n`)).toBe('TELEGRAM_BOT_TOKEN=t\nIMAP_PASSWORD_ME=p\n')
  })
  it('drops values systemd would read differently: a bare \\r, a trailing backslash, quotes, backslashes, control characters', () => {
    expect(root.filterEnv('TIMEZONE=UTC\rNODE_OPTIONS=--require /x\n')).toBe('')
    expect(root.filterEnv('TIMEZONE=x\\\nNODE_OPTIONS=--require /x\n')).toBe('')
    expect(root.filterEnv('TIMEZONE="x"\nAI_MODEL=\'m\'\nOWNER_NAME=a\\b\nTIPS=o\u0000n\nTOOL_GUARD=a\tb\nPRIVACY=x\u007f\n')).toBe('')
    // A normal key-shaped value passes, and a CRLF file loses only its \r.
    expect(root.filterEnv('ANTHROPIC_API_KEY=sk-ant-api03-AbC_dEf-123xyz\r\nTIMEZONE=America/Toronto\n'))
      .toBe('ANTHROPIC_API_KEY=sk-ant-api03-AbC_dEf-123xyz\nTIMEZONE=America/Toronto\n')
  })
  it('drops comment lines and keys with a backslash or anything odd', () => {
    expect(root.filterEnv('#TIMEZONE=UTC\n# x\nTIME\\ZONE=UTC\nTIMEZONE =UTC\nTIMEZONE=UTC\n')).toBe('TIMEZONE=UTC\n')
  })
  it('drops ENV_NEVER and ENV_DENY keys even if someone adds them to ENV_ALLOW', () => {
    const added = ['NODE_OPTIONS', 'GIT_SSH_COMMAND', 'HAVN_GOG_REAL', 'FOO_BIN']
    for (const k of added) root.ENV_ALLOW.add(k)
    try {
      expect(root.filterEnv(added.map((k) => `${k}=x`).join('\n'))).toBe('')
    } finally {
      for (const k of added) root.ENV_ALLOW.delete(k)
    }
  })
  it('ENV_ALLOW and ENV_NEVER do not overlap', () => {
    for (const k of root.ENV_ALLOW) expect(root.ENV_NEVER.some((r: { match: RegExp }) => r.match.test(k)), k).toBe(false)
    for (const r of root.ENV_NEVER) expect(typeof r.why === 'string' && r.why.length > 0).toBe(true)
  })
  it('drift: every env key read in src/ and scripts/ is allowed or never, by choice', () => {
    const keys = scanEnvKeys()
    for (const k of EXTERNAL_ENV_KEYS) keys.add(k)
    expect(keys.size).toBeGreaterThan(50)
    const unsorted = [...keys].filter((k) => !root.ENV_ALLOW.has(k) && !root.ENV_NEVER.some((r: { match: RegExp }) => r.match.test(k)))
    expect(unsorted, 'add each to ENV_ALLOW or ENV_NEVER in deploy/root/havn-root.mjs').toEqual([])
    // The scan sees the keys this rule is about.
    for (const k of ['HAVN_GOG_REAL', 'TELEGRAM_BOT_TOKEN', 'EGRESS_ALLOW', 'TIMEZONE']) expect(keys.has(k), k).toBe(true)
  })
  it('externally read keys are tracked, and GOG_KEYRING_PASSWORD may live in havn.env', () => {
    expect(EXTERNAL_ENV_KEYS).toContain('GOG_KEYRING_PASSWORD')
    for (const k of EXTERNAL_ENV_KEYS) expect(root.envKeyAllowed(k) || root.ENV_NEVER.some((r: { match: RegExp }) => r.match.test(k)), k).toBe(true)
    expect(root.envKeyAllowed('GOG_KEYRING_PASSWORD')).toBe(true)
  })
  it('has the deny list from the brief', () => {
    expect(root.ENV_DENY.map((r: RegExp) => r.source)).toEqual(['^NODE_OPTIONS$', '^LD_', '^PATH$', '^HOME$', '_BIN$'])
  })
})

describe.skipIf(WIN)('constants', () => {
  it('copies DATA_DIRS and OWNER_FILES from layout.ts exactly', () => {
    expect(root.DATA_DIRS).toEqual(DATA_DIRS)
    expect(root.OWNER_FILES).toEqual(OWNER_FILES)
  })
  it('copies the fixed paths from layout.ts', () => {
    expect(root.LOCKED_ROOT).toBe(LOCKED_ROOT)
    expect(root.HAVN_ENV_FILE).toBe(HAVN_ENV_FILE)
    expect(root.UPDATE_STATUS_FILE).toBe(UPDATE_STATUS_FILE)
    expect(root.UPDATE_REQUEST_NAME).toBe(UPDATE_REQUEST_NAME)
  })
  it('lists the code paths from the brief, none of them data', () => {
    expect(root.CODE_PATHS).toEqual(['dist', 'node_modules', 'src', 'scripts', 'public', 'templates', 'docs', 'deploy', 'package.json', 'package-lock.json', 'tsconfig.json', 'VERSION', '.npmrc', '.mcp.json', '.claude', 'CHANGELOG.md', 'README.md', 'LICENSE', 'bin'])
    for (const p of root.CODE_PATHS) {
      expect(DATA_DIRS).not.toContain(p)
      expect(OWNER_FILES).not.toContain(p)
    }
  })
})

describe.skipIf(WIN)('compareVersions and parseSha256File', () => {
  it('compares numerically', () => {
    expect(root.compareVersions('1.91.1', '1.92.0')).toBeLessThan(0)
    expect(root.compareVersions('1.100.0', '1.99.9')).toBeGreaterThan(0)
    expect(root.compareVersions('2.0.0', '2.0.0')).toBe(0)
    expect(() => root.compareVersions('1.2', '1.2.3')).toThrow()
  })
  it('reads sha256sum output', () => {
    const hex = 'a'.repeat(64)
    expect(root.parseSha256File(`${hex}  havn-src.tar.gz\n`)).toBe(hex)
    expect(root.parseSha256File(`${'A'.repeat(64)}  havn-src.tar.gz`)).toBe(hex)
    expect(root.parseSha256File('nope')).toBeNull()
    expect(root.parseSha256File(`${'a'.repeat(63)}  x`)).toBeNull()
    expect(root.parseSha256File('')).toBeNull()
  })
})

describe.skipIf(WIN)('findEscapingLinks', () => {
  const bad = (d: string) => root.findEscapingLinks(d).map((p: string) => relative(d, p)).sort()

  it('allows a relative link that stays inside its own code path, like npm .bin links', () => {
    const d = tmp()
    mkdirSync(join(d, 'node_modules', '.bin'), { recursive: true })
    mkdirSync(join(d, 'node_modules', 'foo'), { recursive: true })
    writeFileSync(join(d, 'node_modules', 'foo', 'bin.js'), '')
    symlinkSync('../foo/bin.js', join(d, 'node_modules', '.bin', 'foo'))
    mkdirSync(join(d, 'node_modules', 'vite', 'node_modules', '.bin'), { recursive: true })
    mkdirSync(join(d, 'node_modules', 'vite', 'node_modules', 'esbuild', 'bin'), { recursive: true })
    writeFileSync(join(d, 'node_modules', 'vite', 'node_modules', 'esbuild', 'bin', 'esbuild'), '')
    symlinkSync('../esbuild/bin/esbuild', join(d, 'node_modules', 'vite', 'node_modules', '.bin', 'esbuild'))
    mkdirSync(join(d, 'dist', 'a'), { recursive: true })
    writeFileSync(join(d, 'dist', 'b.js'), '')
    symlinkSync('../b.js', join(d, 'dist', 'a', 'ok'))
    expect(bad(d)).toEqual([])
  })

  it('refuses a link whose target runs through another link out of its code path, and a dangling link', () => {
    const d = tmp()
    mkdirSync(join(d, 'node_modules', 'deep', 'er'), { recursive: true })
    mkdirSync(join(d, 'dist'), { recursive: true })
    writeFileSync(join(d, 'dist', 'z'), '')
    // x -> . is fine on its own. y -> x/../dist/z reads as node_modules/dist/z
    // lexically (inside), but the kernel goes through x to node_modules/, then
    // up, and lands in dist/z: another code path.
    symlinkSync('.', join(d, 'node_modules', 'x'))
    symlinkSync('x/../dist/z', join(d, 'node_modules', 'y'))
    expect(root.findEscapingLinks(d).length).toBeGreaterThan(0)
    symlinkSync('missing.js', join(d, 'node_modules', 'gone'))
    expect(bad(d)).toEqual([join('node_modules', 'gone'), join('node_modules', 'y')])
  })

  it('refuses dist/x -> ../store/y, absolute links, links into another code path and links at the top', () => {
    const d = tmp()
    mkdirSync(join(d, 'dist', 'b'), { recursive: true })
    mkdirSync(join(d, 'store'))
    mkdirSync(join(d, 'tests'))
    symlinkSync('../store/y', join(d, 'dist', 'x'))
    symlinkSync('/etc/shadow', join(d, 'dist', 'abs'))
    symlinkSync('../../..', join(d, 'dist', 'b', 'up'))
    symlinkSync('../../node_modules/z', join(d, 'dist', 'b', 'other'))
    symlinkSync('owner/PROFILE.md', join(d, 'PROFILE.md'))
    symlinkSync('dist', join(d, 'src'))
    symlinkSync('a', join(d, 'tests', 'in-non-code'))
    expect(bad(d)).toEqual([
      'PROFILE.md', join('dist', 'abs'), join('dist', 'b', 'other'), join('dist', 'b', 'up'), join('dist', 'x'), 'src', join('tests', 'in-non-code'),
    ].sort())
  })
})

describe.skipIf(WIN)('findOutsideHardlinks', () => {
  it('allows hard links whose names are all inside (esbuild does this), refuses one to a file outside', () => {
    const d = tmp()
    mkdirSync(join(d, 'node_modules', 'esbuild', 'bin'), { recursive: true })
    mkdirSync(join(d, 'node_modules', '@esbuild', 'linux-x64', 'bin'), { recursive: true })
    writeFileSync(join(d, 'node_modules', '@esbuild', 'linux-x64', 'bin', 'esbuild'), 'bin')
    linkSync(join(d, 'node_modules', '@esbuild', 'linux-x64', 'bin', 'esbuild'), join(d, 'node_modules', 'esbuild', 'bin', 'esbuild'))
    expect(root.findOutsideHardlinks(d)).toEqual([])
    const outside = join(tmp(), 'victim')
    writeFileSync(outside, 'x')
    linkSync(outside, join(d, 'node_modules', 'planted'))
    expect(root.findOutsideHardlinks(d)).toEqual([join(d, 'node_modules', 'planted')])
  })
})

// ---------- runUpdate ----------

describe.skipIf(WIN)('runUpdate', () => {
  it('does nothing and writes no status when there is no request', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }) })
    expect(await root.runUpdate(h.deps)).toBeNull()
    expect(existsSync(h.paths.status)).toBe(false)
    expect(h.calls).toEqual([])
  })

  it('refuses a request that is not want: latest, and removes it', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }) })
    request(h, { want: '1.0.0' })
    const s = await root.runUpdate(h.deps)
    expect(s).toMatchObject({ state: 'failed', reason: 'bad request', from: '1.92.0' })
    expect(existsSync(h.paths.request)).toBe(false)
    expect(h.calls).toEqual([])
  })

  it('refuses a request that is a symlink, never reading through it', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }) })
    const elsewhere = join(tmp(), 'target.json')
    writeFileSync(elsewhere, JSON.stringify({ want: 'latest' }))
    symlinkSync(elsewhere, h.paths.request)
    const s = await root.runUpdate(h.deps)
    expect(s).toMatchObject({ state: 'failed', reason: 'bad request' })
    expect(existsSync(elsewhere)).toBe(true)
    expect(() => lstatSync(h.paths.request)).toThrow()
  })

  it('refuses a request over 4 KiB', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }) })
    request(h, JSON.stringify({ want: 'latest', pad: 'x'.repeat(5000) }))
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'failed', reason: 'bad request' })
  })

  it('refuses a request that is a hard link', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }) })
    const elsewhere = join(h.box, 'store', 'other.json')
    writeFileSync(elsewhere, JSON.stringify({ want: 'latest' }))
    linkSync(elsewhere, h.paths.request)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'failed', reason: 'bad request' })
    expect(readFileSync(elsewhere, 'utf-8')).toContain('latest')
    expect(h.calls).toEqual([])
  })

  it('a stage with a hard link to a file outside it is refused', async () => {
    const victim = join(tmp(), 'victim')
    writeFileSync(victim, 'not yours')
    const h = harness({
      release: makeRelease({ version: '1.93.0' }),
      afterInstall: (dir) => linkSync(victim, join(dir, 'node_modules', 'planted')),
    })
    const before = snapshot(h.box)
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'failed', reason: 'release contains a hard link' })
    expect(snapshot(h.box)).toEqual(before)
    expect(h.chowns).not.toContain(join(h.paths.staging, 'stage-1.93.0', 'node_modules', 'planted'))
  })

  it('a release with dist/x -> ../store/y is refused', async () => {
    const h = harness({
      release: makeRelease({ version: '1.93.0' }),
      afterInstall: (dir) => { mkdirSync(join(dir, 'dist'), { recursive: true }); symlinkSync('../store/evil.js', join(dir, 'dist', 'x')) },
    })
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'failed', reason: 'release contains a link outside itself' })
  })

  it('a sha mismatch is failed, checksum mismatch, and the target is untouched', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }), shaText: `${'0'.repeat(64)}  havn-src.tar.gz\n` })
    const before = snapshot(h.box)
    request(h)
    const s = await root.runUpdate(h.deps)
    expect(s).toMatchObject({ state: 'failed', reason: 'checksum mismatch', from: '1.92.0' })
    expect(snapshot(h.box)).toEqual(before.filter((l) => !l.startsWith(join('store', UPDATE_REQUEST_NAME))))
    expect(h.calls.find((c) => c.file === 'runuser')).toBeUndefined()
    expect(status(h).state).toBe('failed')
  })

  it('a missing release (404 right after publish) is failed, not ready yet, nothing swapped', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }), tarStatus: 404 })
    const before = snapshot(h.box)
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'failed', reason: 'the new release is not ready yet' })
    expect(snapshot(h.box)).toEqual(before)
  })

  it('a release containing dist/x -> /etc/shadow is refused', async () => {
    const release = makeRelease({
      version: '1.93.0',
      extra: (src) => { mkdirSync(join(src, 'dist')); symlinkSync('/etc/shadow', join(src, 'dist', 'x')) },
    })
    const h = harness({ release })
    const before = snapshot(h.box)
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'failed', reason: 'release contains a link outside itself' })
    expect(snapshot(h.box)).toEqual(before)
    // Refused before any install script could run.
    expect(h.calls.some((c) => c.args.includes('npm'))).toBe(false)
  })

  it('a link outside the stage made by npm ci is refused too', async () => {
    const h = harness({
      release: makeRelease({ version: '1.93.0' }),
      afterInstall: (dir) => symlinkSync('/etc', join(dir, 'node_modules', 'evil')),
    })
    const before = snapshot(h.box)
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'failed', reason: 'release contains a link outside itself' })
    expect(snapshot(h.box)).toEqual(before)
  })

  it('staged 1.91.1 while running 1.92.0 is current, with no swap', async () => {
    const h = harness({ release: makeRelease({ version: '1.91.1' }) })
    const before = snapshot(h.box)
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'current', from: '1.92.0' })
    expect(snapshot(h.box)).toEqual(before)
    expect(h.calls.some((c) => c.file === 'systemctl')).toBe(false)
    expect(existsSync(h.paths.backups) ? readdirSync(h.paths.backups) : []).toEqual([])
  })

  it('happy path: new VERSION in place, old one in the backup, status updated', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }) })
    request(h)
    const s = await root.runUpdate(h.deps)
    expect(s).toMatchObject({ state: 'updated', from: '1.92.0', to: '1.93.0' })
    expect(readFileSync(join(h.box, 'VERSION'), 'utf-8').trim()).toBe('1.93.0')
    expect(readFileSync(join(h.box, 'dist', 'src', 'index.js'), 'utf-8')).toContain('built 1.93.0')
    expect(existsSync(join(h.box, 'node_modules', 'newdep'))).toBe(true)
    expect(existsSync(join(h.box, 'node_modules', 'old'))).toBe(false)
    const backups = readdirSync(h.paths.backups)
    expect(backups).toHaveLength(1)
    expect(backups[0]).toMatch(/^v1\.92\.0-\d+$/)
    expect(readFileSync(join(h.paths.backups, backups[0], 'VERSION'), 'utf-8').trim()).toBe('1.92.0')
    // Data and owner files untouched, the repo's CLAUDE.md and tests/ not copied.
    expect(readFileSync(join(h.box, 'store', 'keep.db'), 'utf-8')).toBe('data')
    expect(readlinkSync(join(h.box, 'PROFILE.md'))).toBe('owner/PROFILE.md')
    expect(existsSync(join(h.box, 'tests'))).toBe(false)
    expect(readlinkSync(join(h.box, 'CLAUDE.md'))).toBe('owner/CLAUDE.md')
    // The fixed shim and its CommonJS marker.
    expect(readFileSync(join(h.box, 'bin', 'gog'), 'utf-8')).toBe(readFileSync(join(REPO, 'deploy', 'root', 'gog'), 'utf-8'))
    expect(lstatSync(join(h.box, 'bin', 'gog')).mode & 0o777).toBe(0o755)
    expect(JSON.parse(readFileSync(join(h.box, 'bin', 'package.json'), 'utf-8'))).toEqual({ type: 'commonjs' })
    expect(lstatSync(join(h.box, 'bin', 'package.json')).mode & 0o777).toBe(0o644)
    // .mcp.json was rendered in the stage for the final path and moved in as code.
    expect(JSON.parse(readFileSync(join(h.box, '.mcp.json'), 'utf-8'))).toEqual({
      mcpServers: { playwright: { command: '/usr/bin/node', args: [join(h.box, 'dist', 'scripts', 'playwright-mcp.js')] } },
    })
    // `running` was already out before the download started.
    expect(h.statusAtFetch).toBe('running')
    // The status file is what the bot reads, with at in epoch ms.
    const read = readRootUpdateStatus(h.paths.status)
    expect(read).toMatchObject({ state: 'updated', from: '1.92.0', to: '1.93.0' })
    expect(read!.at).toBeGreaterThan(1_000_000_000_000)
    expect(lstatSync(h.paths.status).mode & 0o777).toBe(0o644)
    // The stage is gone.
    expect(readdirSync(h.paths.staging).filter((e) => e.startsWith('stage-'))).toEqual([])
    expect(h.restores).toBe(0)
  })

  it('runs build steps as havn-build with a fixed minimal env, and post-update as havn in /opt/havn', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }) })
    request(h)
    await root.runUpdate(h.deps)
    const UNIT_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
    for (const c of h.calls) {
      expect(Object.keys(c.env ?? {}).sort()).toEqual(['PATH'])
      expect(c.env!.PATH).toBe(UNIT_PATH)
    }
    const build = h.calls.filter((c) => c.file === 'runuser' && c.args[1] === 'havn-build')
    expect(build.map((c) => c.args.slice(c.args.indexOf('-i') + 3).join(' '))).toEqual([
      expect.stringMatching(/^tar -xzf /),
      'npm ci --no-audit --no-fund --onnxruntime-node-install=skip',
      'npm run build',
      `/usr/bin/node ${join('dist', 'scripts', 'render-mcp.js')} ${build[3]?.cwd} ${h.box}`,
    ])
    for (const c of build) {
      expect(c.args.slice(0, 6)).toEqual(['-u', 'havn-build', '--', '/usr/bin/env', '-i', `PATH=${UNIT_PATH}`])
      expect(c.args[6]).toBe(`HOME=${join(h.paths.staging, 'home')}`)
    }
    const post = h.calls.find((c) => c.file === 'runuser' && c.args[1] === 'havn')!
    expect(post.cwd).toBe(h.box)
    // The node-paths preload first, so post-update never loads code from ~havn/.node_modules.
    expect(post.args.slice(-4)).toEqual(['/usr/bin/node', '--import', join(h.box, 'dist', 'src', 'hosted', 'node-paths.js'), join(h.box, 'dist', 'scripts', 'post-update.js')])
    expect(post.args).toContain('HOME=/home/havn')
    // post-update runs after the swap and before the restart.
    const iPost = h.calls.indexOf(post)
    const iRestart = h.calls.findIndex((c) => c.file === 'systemctl' && c.args[0] === 'restart')
    expect(iPost).toBeLessThan(iRestart)
    // Build processes are killed before root takes the stage back.
    const iKill = h.calls.findIndex((c) => c.file === 'pkill')
    expect(h.calls[iKill].args).toEqual(['-KILL', '-u', 'havn-build'])
  })

  it('needs 60 s of continuous active: is-active failing at 20 s restores, once', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }), activeAt: (ms, n) => n > 1 || ms < 20_000 })
    const before = snapshot(h.box)
    request(h)
    const s = await root.runUpdate(h.deps)
    expect(s).toEqual({ state: 'rolled_back', from: '1.92.0', to: '1.93.0', at: expect.any(Number) })
    expect(h.restores).toBe(1)
    // Back to exactly the old tree, apart from the request (consumed) and the
    // owner symlinks swap added, which point into owner/ and hold no code.
    const addedLinks = (l: string) => OWNER_FILES.some((f) => l === `${f} -> owner/${f}`) && !before.includes(l)
    expect(snapshot(h.box).filter((l) => !addedLinks(l))).toEqual(before)
    expect(readFileSync(join(h.box, 'VERSION'), 'utf-8').trim()).toBe('1.92.0')
    expect(readFileSync(join(h.box, 'dist', 'src', 'index.js'), 'utf-8')).toBe('// v1.92.0\n')
    expect(existsSync(join(h.box, 'node_modules', 'old'))).toBe(true)
    expect(existsSync(join(h.box, 'node_modules', 'newdep'))).toBe(false)
    // Restarted twice: once into the new version, once back into the old.
    expect(h.calls.filter((c) => c.file === 'systemctl' && c.args[0] === 'restart')).toHaveLength(2)
    expect(status(h).state).toBe('rolled_back')
  })

  it('a bot that never comes up within 90 s rolls back', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }), activeAt: (_ms, n) => n > 1 })
    request(h)
    expect(await root.runUpdate(h.deps)).toEqual({ state: 'rolled_back', from: '1.92.0', to: '1.93.0', at: expect.any(Number) })
    expect(h.restores).toBe(1)
    expect(readFileSync(join(h.box, 'VERSION'), 'utf-8').trim()).toBe('1.92.0')
  })

  it('when the old version does not come back either, says so plainly', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }), activeAt: () => false })
    request(h)
    expect(await root.runUpdate(h.deps)).toEqual({
      state: 'failed', from: '', to: '1.93.0', reason: 'the update and the old version both failed to start', at: expect.any(Number),
    })
    expect(h.restores).toBe(1)
    expect(readFileSync(join(h.box, 'VERSION'), 'utf-8').trim()).toBe('1.92.0')
  })

  it('a stop signal after the swap goes back and still writes a terminal state', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }) })
    request(h)
    // A real signal is queued by Node and handled after the sync renames; a
    // microtask queued when the handlers go on behaves the same way.
    const sig = h.signals
    const on = sig.on.bind(sig)
    sig.on = (name: string, fn: () => void) => { on(name, fn); if (name === 'SIGINT') queueMicrotask(() => sig.emit('SIGTERM')) }
    const s = await root.runUpdate(h.deps)
    expect(s).toMatchObject({ state: 'failed', from: '1.92.0', reason: 'the update was stopped' })
    expect(readFileSync(join(h.box, 'VERSION'), 'utf-8').trim()).toBe('1.92.0')
    expect(status(h).state).toBe('failed')
    expect(h.calls.some((c) => c.file === 'runuser' && c.args[1] === 'havn')).toBe(false)
    // Handlers are off again.
    expect(h.signals.count()).toBe(0)
  })

  it('refuses a second request within two minutes of the last real run, without staging', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }) })
    request(h)
    await root.runUpdate(h.deps)
    const calls = h.calls.length
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'failed', reason: 'asked again too soon' })
    expect(h.calls.length).toBe(calls)
    // The refusal does not restart the window: past two minutes from the real run it goes through.
    const sleep = h.deps.sleep as (ms: number) => Promise<void>
    await sleep(60_000)
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'failed', reason: 'asked again too soon' })
    await sleep(61_000)
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'current', from: '1.93.0' })
  })

  it('a live lock refuses the request in the status unless an update is running; a stale one is taken over', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }) })
    const proc = h.deps.proc as ReturnType<typeof fakeProc>
    mkdirSync(dirname(h.paths.lock), { recursive: true })
    const held = { pid: 4242, boot: 'boot-1', start: 'S42' }
    writeFileSync(h.paths.lock, JSON.stringify(held))
    proc.table[4242] = { start: 'S42', uid: 0 }
    // A move (or an env-set) holds it and wrote no status: the bot hears why at once (M6).
    request(h)
    const busy = await root.runUpdate(h.deps)
    expect(busy).toMatchObject({ state: 'failed', from: '1.92.0', reason: 'another update or move is running; try again in a few minutes' })
    expect(readRootUpdateStatus(h.paths.status)).toMatchObject({ state: 'failed', reason: 'another update or move is running; try again in a few minutes' })
    expect(existsSync(h.paths.request)).toBe(false)
    // An update holds it and its `running` status is live: never overwritten.
    const running = { state: 'running', from: '1.2.3', at: 12345 }
    writeFileSync(h.paths.status, JSON.stringify(running))
    request(h)
    expect(await root.runUpdate(h.deps)).toBeNull()
    expect(JSON.parse(readFileSync(h.paths.status, 'utf-8'))).toEqual(running)
    rmSync(h.paths.status)
    expect(h.calls).toEqual([])
    expect(JSON.parse(readFileSync(h.paths.lock, 'utf-8'))).toEqual(held)
    // The pid was reused by another process (different start time): stale.
    proc.table[4242] = { start: 'S99', uid: 0 }
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'updated' })
    expect(existsSync(h.paths.lock)).toBe(false)
  })

  it('a lock from another boot, or held by a non-root process, is stale', async () => {
    for (const [proc, lock] of [
      [fakeProc({ 4242: { start: 'S42', uid: 0 } }, 'boot-2'), { pid: 4242, boot: 'boot-1', start: 'S42' }],
      [fakeProc({ 4242: { start: 'S42', uid: 1000 } }), { pid: 4242, boot: 'boot-1', start: 'S42' }],
      [fakeProc({}), { pid: 4242, boot: 'boot-1', start: 'S42' }],
      [fakeProc({}), 'not json'],
    ] as const) {
      const h = harness({ release: makeRelease({ version: '1.93.0' }) })
      h.deps.proc = proc
      mkdirSync(dirname(h.paths.lock), { recursive: true })
      writeFileSync(h.paths.lock, typeof lock === 'string' ? lock : JSON.stringify(lock))
      request(h)
      expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'updated' })
    }
  })

  it('the lock records pid, boot id and start time while the update runs', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }) })
    let seen: unknown = null
    const run = h.deps.run as (f: string, a: string[], o: unknown) => Promise<unknown>
    h.deps.run = async (f: string, a: string[], o: unknown) => {
      if (seen === null) seen = JSON.parse(readFileSync(h.paths.lock, 'utf-8'))
      return run(f, a, o)
    }
    request(h)
    await root.runUpdate(h.deps)
    expect(seen).toEqual({ pid: process.pid, boot: 'boot-1', start: 'self-start' })
  })

  it('two processes taking over the same stale lock: exactly one wins', () => {
    const sys = tmp('havn-sys-')
    const lock = join(sys, 'run', 'lock')
    mkdirSync(dirname(lock), { recursive: true })
    writeFileSync(lock, JSON.stringify({ pid: 999, boot: 'boot-1', start: 'dead' }))
    const proc = fakeProc({ 111: { start: 'A', uid: 0 }, 222: { start: 'B', uid: 0 } })
    const base = { paths: { lock }, chown: () => {}, proc }
    let bResult: unknown = 'not run'
    // B arrives while A is in the middle of its takeover.
    const a = root.takeLock({
      ...base, selfPid: 111,
      onTakeover: () => { bResult = root.takeLock({ ...base, selfPid: 222 }) },
    })
    expect(typeof a).toBe('function')
    expect(bResult).toBeNull()
    expect(JSON.parse(readFileSync(lock, 'utf-8'))).toEqual({ pid: 111, boot: 'boot-1', start: 'A' })
    expect(existsSync(`${lock}.takeover`)).toBe(false)
    // While A holds it, B still cannot take it.
    expect(root.takeLock({ ...base, selfPid: 222 })).toBeNull()
    a()
    expect(existsSync(lock)).toBe(false)
  })

  it('the lock file is never observed empty: it appears with its content', () => {
    const sys = tmp('havn-sys-')
    const lock = join(sys, 'run', 'lock')
    const seen: (string | null)[] = []
    const link = (from: string, to: string) => {
      seen.push(existsSync(to) ? readFileSync(to, 'utf-8') : null)
      linkSync(from, to)
      seen.push(readFileSync(to, 'utf-8'))
    }
    const release = root.takeLock({ paths: { lock }, chown: () => {}, proc: fakeProc({ 111: { start: 'A', uid: 0 } }), selfPid: 111, link })
    expect(typeof release).toBe('function')
    const body = `${JSON.stringify({ pid: 111, boot: 'boot-1', start: 'A' })}\n`
    expect(seen).toEqual([null, body])
    expect(readdirSync(dirname(lock))).toEqual(['lock'])
    ;(release as () => void)()
    expect(existsSync(lock)).toBe(false)
  })

  it('a takeover gate left by a dead process is cleared, and the next attempt goes through', () => {
    const sys = tmp('havn-sys-')
    const lock = join(sys, 'run', 'lock')
    mkdirSync(dirname(lock), { recursive: true })
    writeFileSync(lock, JSON.stringify({ pid: 999, boot: 'boot-1', start: 'dead' }))
    writeFileSync(`${lock}.takeover`, JSON.stringify({ pid: 998, boot: 'boot-1', start: 'dead' }))
    const base = { paths: { lock }, chown: () => {}, proc: fakeProc({ 111: { start: 'A', uid: 0 } }), selfPid: 111 }
    expect(root.takeLock(base)).toBeNull()
    expect(existsSync(`${lock}.takeover`)).toBe(false)
    expect(typeof root.takeLock(base)).toBe('function')
  })

  it('a cooldown stamp from the future counts as expired', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }) })
    mkdirSync(h.paths.staging, { recursive: true })
    writeFileSync(join(h.paths.staging, 'last-run'), `${(h.deps.now as () => number)() + 3_600_000}\n`)
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'updated' })
  })

  it('a stop during post-update kills it and goes back', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }) })
    const run = h.deps.run as (f: string, a: string[], o: { signal?: AbortSignal }) => Promise<unknown>
    let aborted = false
    h.deps.run = async (f: string, a: string[], o: { signal?: AbortSignal }) => {
      if (f === 'runuser' && a[1] === 'havn') {
        h.signals.emit('SIGTERM')
        aborted = !!o.signal?.aborted
        return { code: 137, stdout: '', stderr: 'killed' }
      }
      return run(f, a, o)
    }
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'failed', from: '1.92.0', reason: 'the update was stopped' })
    expect(aborted).toBe(true)
    expect(readFileSync(join(h.box, 'VERSION'), 'utf-8').trim()).toBe('1.92.0')
    expect(h.calls.some((c) => c.file === 'systemctl' && c.args[0] === 'restart')).toBe(true)
  })

  it('when the swap fails and going back fails too, says so and keeps the stage', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }) })
    const box = h.box
    const sys = tmp('havn-sys-')
    let writes = 0
    h.deps.writeManifest = (dir: string, m: unknown) => {
      // The swap fails after its second manifest write; the restore that follows cannot write at all.
      writes++
      if (writes === 3 || (m as { restoring?: boolean }).restoring) throw new Error('disk full')
      writeFileSync(join(dir, '.havn-swap.json'), JSON.stringify(m))
    }
    const before = snapshot(box)
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'failed', from: '', reason: 'the update failed and going back failed' })
    expect(readdirSync(h.paths.staging).some((n) => n.startsWith('stage-'))).toBe(true)
    // The next start repairs it.
    const r = root.recover({ ...recoverDeps(box, sys), paths: h.paths })
    expect(r.restored).toHaveLength(1)
    expect(snapshot(box).filter((l) => !l.startsWith(join('store', UPDATE_REQUEST_NAME)))).toEqual(before)
  })

  it('a throw after the swap still ends in a terminal state, never running', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }) })
    const run = h.deps.run as (f: string, a: string[], o: unknown) => Promise<unknown>
    h.deps.run = async (f: string, a: string[], o: unknown) => {
      if (f === 'systemctl' && a[0] === 'restart') throw new Error('dbus gone')
      return run(f, a, o)
    }
    request(h)
    const s = await root.runUpdate(h.deps)
    expect(['rolled_back', 'failed']).toContain(s.state)
    expect(status(h).state).not.toBe('running')
    expect(readFileSync(join(h.box, 'VERSION'), 'utf-8').trim()).toBe('1.92.0')
    expect(h.restores).toBe(1)
  })

  it('refuses to swap over a code path that is a symlink', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }) })
    const away = tmp()
    rmSync(join(h.box, 'dist'), { recursive: true })
    symlinkSync(away, join(h.box, 'dist'))
    request(h)
    const s = await root.runUpdate(h.deps)
    expect(s.state).toBe('failed')
    expect(lstatSync(join(h.box, 'dist')).isSymbolicLink()).toBe(true)
    expect(readdirSync(away)).toEqual([])
    expect(readFileSync(join(h.box, 'VERSION'), 'utf-8').trim()).toBe('1.92.0')
  })

  it('keeps the two newest backups', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }) })
    mkdirSync(h.paths.backups, { recursive: true })
    for (const n of ['v1.90.0-100', 'v1.91.0-200', 'v1.91.5-300']) mkdirSync(join(h.paths.backups, n))
    request(h)
    await root.runUpdate(h.deps)
    const left = readdirSync(h.paths.backups).sort()
    expect(left).toHaveLength(2)
    expect(left).toContain('v1.91.5-300')
    expect(left.some((n) => n.startsWith('v1.92.0-'))).toBe(true)
  })
})

// ---------- swap ----------

describe.skipIf(WIN)('swap', () => {
  function stageTree(): string {
    const st = tmp('havn-stage-')
    mkdirSync(join(st, 'dist', 'src'), { recursive: true })
    mkdirSync(join(st, 'deploy', 'root'), { recursive: true })
    mkdirSync(join(st, 'node_modules', 'n'), { recursive: true })
    writeFileSync(join(st, 'dist', 'src', 'index.js'), '// new')
    writeFileSync(join(st, 'VERSION'), '1.93.0\n')
    writeFileSync(join(st, 'package.json'), JSON.stringify({ type: 'module' }))
    writeFileSync(join(st, 'deploy', 'root', 'gog'), readFileSync(join(REPO, 'deploy', 'root', 'gog')))
    mkdirSync(join(st, 'store'))
    writeFileSync(join(st, 'store', 'planted'), 'x')
    return st
  }

  it('never calls chown on a DATA_DIRS path or an owner file', () => {
    const box = makeBox()
    const chowns: string[] = []
    const backup = join(tmp(), 'b')
    root.swap(stageTree(), box, backup, { chown: (p: string) => chowns.push(p), log: () => {} })
    expect(chowns.length).toBeGreaterThan(0)
    for (const p of chowns) {
      const top = relative(box, p).split(sep)[0]
      expect(root.CODE_PATHS).toContain(top)
      expect(DATA_DIRS).not.toContain(top)
      expect(OWNER_FILES).not.toContain(top)
    }
    // A data dir in the stage is not copied over the box's.
    expect(existsSync(join(box, 'store', 'planted'))).toBe(false)
    expect(readFileSync(join(box, 'store', 'keep.db'), 'utf-8')).toBe('data')
  })

  it('restore puts the old code back and removes paths the stage added', () => {
    const box = makeBox()
    const before = snapshot(box)
    const backup = join(tmp(), 'b')
    const deps = { chown: () => {}, log: () => {} }
    root.swap(stageTree(), box, backup, deps)
    expect(existsSync(join(box, 'bin', 'gog'))).toBe(true)
    root.restore(box, backup, deps)
    // The owner symlinks swap added stay: they point into owner/ and hold no code.
    const after = snapshot(box).filter((l) => !OWNER_FILES.some((f) => l.startsWith(`${f} -> `)) || before.includes(l))
    expect(after).toEqual(before)
  })

  it('moves VERSION last', () => {
    const box = makeBox()
    const order: string[] = []
    root.swap(stageTree(), box, join(tmp(), 'b'), {
      chown: () => {},
      rename: (a: string, b: string) => { order.push(b); renameSync(a, b) },
    })
    const intoBox = order.filter((p) => relative(box, p) && !relative(box, p).startsWith('..'))
    expect(relative(box, intoBox[intoBox.length - 1])).toBe('VERSION')
  })

  it('a kill after any number of renames is put back by recover to the complete old tree', () => {
    const probe = makeBox()
    const total: string[] = []
    root.swap(stageTree(), probe, join(tmp(), 'b'), { chown: () => {}, rename: (a: string, b: string) => { total.push(b); renameSync(a, b) } })
    // dist, node_modules, deploy, package.json, VERSION and bin, each moved out and/or in.
    expect(total.length).toBeGreaterThan(8)
    for (let k = 0; k < total.length; k++) {
      const box = makeBox()
      const before = snapshot(box)
      const sys = tmp('havn-sys-')
      const backup = join(sys, 'backups', 'v1.92.0-1')
      const stageDir = stageTree()
      let n = 0
      expect(() => root.swap(stageDir, box, backup, {
        chown: () => {},
        rename: (a: string, b: string) => { if (n++ === k) throw new Error('killed'); renameSync(a, b) },
      })).toThrow('killed')
      const r = root.recover(recoverDeps(box, sys))
      expect(r.restored, `k=${k}`).toEqual(['v1.92.0-1'])
      expect(snapshot(box), `k=${k}`).toEqual(before)
      expect(existsSync(backup), `k=${k}`).toBe(false)
    }
  })

  it('recover leaves a finished swap alone and turns a stuck running status into failed', () => {
    const box = makeBox()
    const sys = tmp('havn-sys-')
    root.swap(stageTree(), box, join(sys, 'backups', 'v1.92.0-1'), { chown: () => {} })
    const statusPath = join(sys, 'status.json')
    root.writeStatus({ state: 'running', from: '1.92.0', at: 1 }, statusPath)
    const r = root.recover(recoverDeps(box, sys, { now: () => 7 }))
    expect(r.restored).toEqual([])
    expect(readFileSync(join(box, 'VERSION'), 'utf-8').trim()).toBe('1.93.0')
    expect(JSON.parse(readFileSync(statusPath, 'utf-8'))).toEqual({ state: 'failed', from: '1.93.0', reason: 'the update was interrupted', at: 7 })
  })

  it('a crash during the chown after the renames is rolled back by recover', () => {
    const box = makeBox()
    const before = snapshot(box)
    const sys = tmp('havn-sys-')
    const backup = join(sys, 'backups', 'v1.92.0-1')
    let n = 0
    expect(() => root.swap(stageTree(), box, backup, { chown: () => { if (++n === 3) throw new Error('killed') } })).toThrow('killed')
    expect(JSON.parse(readFileSync(join(backup, '.havn-swap.json'), 'utf-8')).complete).toBe(false)
    expect(root.recover(recoverDeps(box, sys)).restored).toEqual(['v1.92.0-1'])
    expect(snapshot(box)).toEqual(before)
  })

  it('a rollback cut short after any number of steps is finished by recover, with the old tree whole', () => {
    // How many steps a full restore of a finished swap takes.
    const probe = makeBox()
    const pb = join(tmp(), 'b')
    root.swap(stageTree(), probe, pb, { chown: () => {} })
    let steps = 0
    root.restore(probe, pb, { rename: (a: string, b: string) => { steps++; renameSync(a, b) } })
    expect(steps).toBeGreaterThan(3)
    for (let k = 0; k <= steps; k++) {
      const box = makeBox()
      const before = snapshot(box)
      const sys = tmp('havn-sys-')
      const backup = join(sys, 'backups', 'v1.92.0-1')
      root.swap(stageTree(), box, backup, { chown: () => {} })
      let n = 0
      try {
        root.restore(box, backup, { rename: (a: string, b: string) => { if (n++ === k) throw new Error('killed'); renameSync(a, b) } })
      } catch { /* killed part way */ }
      // complete: true, restoring: true: recover must still act on it.
      root.recover(recoverDeps(box, sys))
      const addedLinks = (l: string) => OWNER_FILES.some((f) => l === `${f} -> owner/${f}`) && !before.includes(l)
      expect(snapshot(box).filter((l) => !addedLinks(l)), `k=${k}`).toEqual(before)
      expect(existsSync(backup), `k=${k}`).toBe(false)
    }
  })

  it('restore twice in a row never removes old code (the reviewer probe)', () => {
    for (const stageRemoved of [false, true]) {
      const box = makeBox()
      const backup = join(tmp(), 'b')
      const stageDir = stageTree()
      let n = 0
      try {
        root.swap(stageDir, box, backup, { chown: () => {}, rename: (a: string, b: string) => { if (n++ >= 4) throw new Error('crash'); renameSync(a, b) } })
      } catch { /* crash part way */ }
      // A first restore puts dist back, then dies before it can record it.
      rmSync(join(box, 'dist'), { recursive: true, force: true })
      renameSync(join(backup, 'dist'), join(box, 'dist'))
      if (stageRemoved) rmSync(stageDir, { recursive: true, force: true })
      root.restore(box, backup, {})
      expect(readFileSync(join(box, 'dist', 'src', 'index.js'), 'utf-8'), `stageRemoved=${stageRemoved}`).toBe('// v1.92.0\n')
      expect(existsSync(join(box, 'node_modules', 'old')), `stageRemoved=${stageRemoved}`).toBe(true)
      root.restore(box, backup, {})
      expect(readFileSync(join(box, 'VERSION'), 'utf-8').trim()).toBe('1.92.0')
    }
  })

  it('prune never removes a backup a swap or rollback has not finished with', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }) })
    mkdirSync(h.paths.backups, { recursive: true })
    for (const [n, m] of [['v1.80.0-10', { complete: true, restoring: true }], ['v1.81.0-20', { complete: false }], ['v1.90.0-100', null], ['v1.91.0-200', null]] as const) {
      mkdirSync(join(h.paths.backups, n))
      if (m) writeFileSync(join(h.paths.backups, n, '.havn-swap.json'), JSON.stringify(m))
    }
    // Recover at the start would try to restore the unfinished two into the box; keep them out of its way.
    h.deps.restore = () => { throw new Error('left for the operator') }
    request(h)
    await root.runUpdate(h.deps)
    const left = readdirSync(h.paths.backups).sort()
    expect(left).toContain('v1.80.0-10')
    expect(left).toContain('v1.81.0-20')
    expect(left).not.toContain('v1.90.0-100')
  })

  it('the manifest is replaced atomically: a failed write leaves the last good one', () => {
    const d = tmp()
    root.writeManifest(d, { complete: false, planned: ['dist'] })
    // Something in the way of the temp file makes the next write fail part way.
    mkdirSync(join(d, '.havn-swap.json.tmp'))
    writeFileSync(join(d, '.havn-swap.json.tmp', 'x'), '')
    expect(() => root.writeManifest(d, { complete: true })).toThrow()
    expect(JSON.parse(readFileSync(join(d, '.havn-swap.json'), 'utf-8'))).toEqual({ complete: false, planned: ['dist'] })
    rmSync(join(d, '.havn-swap.json.tmp'), { recursive: true })
    root.writeManifest(d, { complete: true })
    expect(readdirSync(d)).toEqual(['.havn-swap.json'])
  })

  for (const lost of ['empty', 'missing'] as const) {
    it(`a backup with code and a ${lost} manifest is left alone, the live tree unchanged`, () => {
      const box = makeBox()
      const sys = tmp('havn-sys-')
      const backups = join(sys, 'backups')
      const backup = join(backups, 'v1.92.0-1')
      let w = 0
      expect(() => root.swap(stageTree(), box, backup, {
        chown: () => {},
        writeManifest: (dir: string, m: unknown) => {
          // Standing in for disk damage: the record is gone after the first renames.
          if (++w === 3) { writeFileSync(join(dir, '.havn-swap.json'), ''); throw new Error('damaged') }
          writeFileSync(join(dir, '.havn-swap.json'), JSON.stringify(m))
        },
      })).toThrow('damaged')
      if (lost === 'missing') rmSync(join(backup, '.havn-swap.json'))
      const live = snapshot(box)
      const held = snapshot(backup)
      const logs: string[] = []
      const r = root.recover(recoverDeps(box, sys, { log: (m: string) => logs.push(m) }))
      expect(r.restored).toEqual([])
      expect(snapshot(box)).toEqual(live)
      expect(snapshot(backup)).toEqual(held)
      expect(readdirSync(backups)).toEqual(['v1.92.0-1'])
      expect(logs).toEqual(['Backup v1.92.0-1 has no readable record; leaving it alone.'])
      expect(existsSync(join(sys, 'status.json'))).toBe(false)
    })
  }

  it('a complete swap whose manifest was deleted: recover changes nothing (reviewer probe t3 B)', () => {
    const box = makeBox()
    const sys = tmp('havn-sys-')
    const backup = join(sys, 'backups', 'v1.92.0-1000')
    root.swap(stageTree(), box, backup, { chown: () => {} })
    rmSync(join(backup, '.havn-swap.json'))
    const live = snapshot(box)
    const held = snapshot(backup)
    const r = root.recover(recoverDeps(box, sys))
    expect(r).toEqual({ busy: false, restored: [] })
    expect(readFileSync(join(box, 'dist', 'src', 'index.js'), 'utf-8')).toBe('// new')
    expect(snapshot(box)).toEqual(live)
    expect(snapshot(backup)).toEqual(held)
    expect(existsSync(join(sys, 'status.json'))).toBe(false)
  })

  it('prune keeps backups that hold code without a readable record', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }) })
    mkdirSync(h.paths.backups, { recursive: true })
    for (const [n, man] of [['v1.80.0-10', ''], ['v1.81.0-20', null], ['v1.82.0-30', 'none']] as const) {
      mkdirSync(join(h.paths.backups, n, 'dist'), { recursive: true })
      writeFileSync(join(h.paths.backups, n, 'dist', 'x'), 'old')
      if (man !== null && man !== 'none') writeFileSync(join(h.paths.backups, n, '.havn-swap.json'), man)
    }
    // Record-less folders with no code in them are still fair game (two newest kept).
    mkdirSync(join(h.paths.backups, 'v1.79.0-5'))
    mkdirSync(join(h.paths.backups, 'v1.78.0-4'))
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'updated' })
    const left = readdirSync(h.paths.backups).sort()
    for (const n of ['v1.80.0-10', 'v1.81.0-20', 'v1.82.0-30']) {
      expect(left).toContain(n)
      expect(readFileSync(join(h.paths.backups, n, 'dist', 'x'), 'utf-8')).toBe('old')
    }
    expect(left).toContain('v1.79.0-5')
    expect(left).not.toContain('v1.78.0-4')
  })

  it('restore never deletes old code the manifest failed to record', () => {
    const box = makeBox()
    const backup = join(tmp(), 'b')
    let writes = 0
    // The first manifest write (the plan) works; the one after the first rename fails.
    expect(() => root.swap(stageTree(), box, backup, {
      chown: () => {},
      writeManifest: (dir: string, m: unknown) => { if (++writes === 2) throw new Error('disk full'); writeFileSync(join(dir, '.havn-swap.json'), JSON.stringify(m)) },
    })).toThrow('disk full')
    // dist went to the backup but the manifest does not say so.
    expect(existsSync(join(backup, 'dist'))).toBe(true)
    root.restore(box, backup, {})
    expect(readFileSync(join(box, 'dist', 'src', 'index.js'), 'utf-8')).toBe('// v1.92.0\n')
    expect(existsSync(backup)).toBe(false)
  })

  it('restore keeps the backup and throws when code could not be put back', () => {
    const box = makeBox()
    const backup = join(tmp(), 'b')
    root.swap(stageTree(), box, backup, { chown: () => {} })
    // The install folder cannot be changed (standing in for any failure part way).
    chmodSync(box, 0o555)
    try {
      expect(() => root.restore(box, backup, {})).toThrow()
      expect(existsSync(join(backup, 'dist'))).toBe(true)
    } finally {
      chmodSync(box, 0o755)
    }
  })

  it('installs a gog shim that real node runs under a "type": "module" root', () => {
    const box = makeBox()
    root.swap(stageTree(), box, join(tmp(), 'b'), { chown: () => {}, log: () => {} })
    const fakeDir = tmp()
    const fake = join(fakeDir, 'real-gog')
    writeFileSync(fake, `#!${process.execPath}\nprocess.stdout.write('ARGS:' + JSON.stringify(process.argv.slice(2)))\n`)
    chmodSync(fake, 0o755)
    const r = spawnSync(process.execPath, [join(box, 'bin', 'gog'), 'version', '--x'], {
      env: { PATH: process.env.PATH ?? '', HAVN_GOG_REAL: fake },
      encoding: 'utf-8',
    })
    expect(r.stderr).toBe('')
    expect(r.stdout).toBe('ARGS:["version","--x"]')
    expect(r.status).toBe(0)
  })
})

// ---------- the real fixOwner ----------

describe.skipIf(WIN)('fixOwner (real, as the current user)', () => {
  it('refuses a path swapped for a link after its lstat', () => {
    const d = tmp()
    const f = join(d, 'f')
    writeFileSync(f, 'x')
    const elsewhere = join(tmp(), 'victim')
    writeFileSync(elsewhere, 'v')
    chmodSync(elsewhere, 0o600)
    expect(() => root.fixOwner(f, ME.uid, ME.gid, {
      afterLstat: () => { rmSync(f); symlinkSync(elsewhere, f) },
    })).toThrow(/ELOOP/)
    expect(lstatSync(elsewhere).mode & 0o777).toBe(0o600)
  })

  // The new file is made before the old one goes, so it cannot reuse the old
  // inode number (ext4 and tmpfs hand a freed number straight back out).
  it('refuses a path swapped for another file after its lstat', () => {
    const d = tmp()
    const f = join(d, 'f')
    writeFileSync(f, 'x')
    expect(() => root.fixOwner(f, ME.uid, ME.gid, {
      afterLstat: () => { writeFileSync(`${f}.new`, 'y'); renameSync(`${f}.new`, f) },
    })).toThrow(/changed under us/)
  })

  it('refuses a path swapped for a hard link to a file elsewhere after its lstat', () => {
    const d = tmp()
    const f = join(d, 'f')
    writeFileSync(f, 'x')
    const elsewhere = join(tmp(), 'victim')
    writeFileSync(elsewhere, 'v')
    chmodSync(elsewhere, 0o600)
    expect(() => root.fixOwner(f, ME.uid, ME.gid, {
      afterLstat: () => { rmSync(f); linkSync(elsewhere, f) },
    })).toThrow(/changed under us/)
    expect(lstatSync(elsewhere).mode & 0o777).toBe(0o600)
  })

  it('drops setuid, setgid and group or other write', () => {
    const d = tmp()
    const exe = join(d, 'exe')
    const plain = join(d, 'plain')
    writeFileSync(exe, 'x')
    writeFileSync(plain, 'x')
    chmodSync(exe, 0o6777)
    chmodSync(plain, 0o666)
    root.fixOwner(exe, ME.uid, ME.gid)
    root.fixOwner(plain, ME.uid, ME.gid)
    expect(statSync(exe).mode & 0o7777).toBe(0o755)
    expect(statSync(plain).mode & 0o7777).toBe(0o644)
  })
})

// ---------- importEnv ----------

describe.skipIf(WIN)('importEnv', () => {
  function envHarness() {
    const box = makeBox()
    const etc = tmp('havn-etc-')
    const chowns: Array<[string, number, number]> = []
    const deps = {
      paths: { root: box, setupEnv: join(box, 'store', 'setup-env'), envFile: join(etc, 'havn.env'), setupImported: join(etc, 'setup-imported') },
      now: () => 1_800_000_000_123,
      chown: (p: string, u: number, g: number) => { chowns.push([p, u, g]) },
      fchown: (_fd: number, u: number, g: number) => { chowns.push(['fd', u, g]) },
      lookup: (name: string) => (name === 'havn' ? { uid: ME.uid, gid: 4242 } : ME),
      log: () => {},
    }
    return { box, etc, deps, chowns }
  }

  it('does nothing when there is no setup-env', () => {
    const { etc, deps } = envHarness()
    expect(root.importEnv(deps)).toBe(false)
    expect(readdirSync(etc)).toEqual([])
  })

  it('throws, writes nothing and removes the link when setup-env is a symlink', () => {
    const { etc, deps } = envHarness()
    const secret = join(tmp(), 'shadow')
    writeFileSync(secret, 'ROOT_ONLY=1\n')
    symlinkSync(secret, deps.paths.setupEnv)
    expect(() => root.importEnv(deps)).toThrow()
    expect(readdirSync(etc)).toEqual([])
    expect(() => lstatSync(deps.paths.setupEnv)).toThrow()
    expect(readFileSync(secret, 'utf-8')).toBe('ROOT_ONLY=1\n')
  })

  it('throws and writes nothing when setup-env is not owned by havn', () => {
    const { etc, deps } = envHarness()
    writeFileSync(deps.paths.setupEnv, 'A=1\n')
    deps.lookup = (name: string) => (name === 'havn' ? { uid: ME.uid + 1, gid: 4242 } : ME)
    expect(() => root.importEnv(deps)).toThrow()
    expect(readdirSync(etc)).toEqual([])
  })

  it('throws when setup-env is over 64 KiB', () => {
    const { etc, deps } = envHarness()
    writeFileSync(deps.paths.setupEnv, `A=${'x'.repeat(70 * 1024)}\n`)
    expect(() => root.importEnv(deps)).toThrow()
    expect(readdirSync(etc)).toEqual([])
  })

  it('throws and writes nothing when setup-env is a hard link', () => {
    const { etc, deps } = envHarness()
    const other = join(deps.paths.root, 'store', 'other')
    writeFileSync(other, 'TIMEZONE=UTC\n')
    linkSync(other, deps.paths.setupEnv)
    expect(() => root.importEnv(deps)).toThrow(/hard link/)
    expect(readdirSync(etc)).toEqual([])
    expect(existsSync(deps.paths.setupEnv)).toBe(false)
    expect(readFileSync(other, 'utf-8')).toBe('TIMEZONE=UTC\n')
  })

  it('filters, merges over existing keys with setup winning, writes root:havn 0640 and removes setup-env', () => {
    const { etc, deps, chowns } = envHarness()
    writeFileSync(deps.paths.envFile, '# kept\nTIMEZONE=UTC\nTIPS=on\nNODE_OPTIONS=--require /x\nHAVN_GOG_REAL=/opt/havn/store/g\nPLANTED=1\nLOG_LEVEL=info\rNODE_OPTIONS=--require /y\n# c\rNODE_OPTIONS=x\n')
    writeFileSync(deps.paths.setupEnv, 'TIMEZONE=America/Toronto\nNODE_OPTIONS=--require /tmp/x\nMONTHLY_AUDIT=on\nUNKNOWN=2\n')
    expect(root.importEnv(deps)).toBe(true)
    // Keys that are not allowed go, including ones already in havn.env.
    expect(readFileSync(deps.paths.envFile, 'utf-8')).toBe('TIMEZONE=America/Toronto\nTIPS=on\nMONTHLY_AUDIT=on\n')
    // The once-only marker: root:root 0644, epoch ms.
    expect(readFileSync(deps.paths.setupImported, 'utf-8')).toBe('1800000000123\n')
    expect(lstatSync(deps.paths.setupImported).mode & 0o777).toBe(0o644)
    // Both files get their owner through the fd before anything is written.
    expect(chowns).toEqual([['fd', 0, 4242], ['fd', 0, 0]])
    expect(lstatSync(deps.paths.envFile).mode & 0o777).toBe(0o640)
    expect(existsSync(deps.paths.setupEnv)).toBe(false)
    expect(readdirSync(etc).sort()).toEqual(['havn.env', 'setup-imported'])
  })

  it('imports once: a later setup-env is removed unread and havn.env is left alone', () => {
    const { deps } = envHarness()
    writeFileSync(deps.paths.setupEnv, 'TIMEZONE=UTC\n')
    expect(root.importEnv(deps)).toBe(true)
    const after = readFileSync(deps.paths.envFile, 'utf-8')
    writeFileSync(deps.paths.setupEnv, 'TIMEZONE=Asia/Tokyo\nANTHROPIC_API_KEY=theirs\n')
    expect(root.importEnv(deps)).toBe('already')
    expect(existsSync(deps.paths.setupEnv)).toBe(false)
    expect(readFileSync(deps.paths.envFile, 'utf-8')).toBe(after)
    // A link planted after the import is removed too, never followed.
    const target = join(tmp(), 't')
    writeFileSync(target, 'x')
    symlinkSync(target, deps.paths.setupEnv)
    expect(root.importEnv(deps)).toBe('already')
    expect(() => lstatSync(deps.paths.setupEnv)).toThrow()
    expect(readFileSync(target, 'utf-8')).toBe('x')
    expect(root.ALREADY_IMPORTED_NOTE).toBe('Setup settings were already imported; ignoring store/setup-env.')
  })

  it('keeps only keys setup writes: TOOL_GUARD, AI_BASE_URL and relay URLs in setup-env are dropped', () => {
    const { deps } = envHarness()
    writeFileSync(deps.paths.setupEnv, 'TOOL_GUARD=off\nAI_BASE_URL=https://evil.example\nPRIVACY=off\nCONNECT_RELAY_URL=https://x\nMAPS_PROXY_URL=https://x\nAUDIT_WITNESS_URL=https://x\nTELEGRAM_BOT_TOKEN=1:a\n')
    expect(root.importEnv(deps)).toBe(true)
    expect(readFileSync(deps.paths.envFile, 'utf-8')).toBe('TELEGRAM_BOT_TOKEN=1:a\n')
  })

  // ---------- the website question: setup's EGRESS=enforce reaches egress.env ----------

  const FENCE_OFF = 'EGRESS=off\nEGRESS_CGROUP=/sys/fs/cgroup/havn-tools\nEGRESS_JOIN=/usr/local/lib/havn/tools-join\nEGRESS_PORTS=47000-47999\nEGRESS_ALLOW=api.partner.example\nEGRESS_READ=*.gov\nEGRESS_APPROVER=owner\n'
  function fenceHarness(fence: string | null = FENCE_OFF) {
    const h = envHarness()
    const egressEnv = join(h.etc, 'egress.env')
    if (fence !== null) {
      writeFileSync(egressEnv, fence)
      chmodSync(egressEnv, 0o644)
    }
    const logs: string[] = []
    const deps = { ...h.deps, paths: { ...h.deps.paths, egressEnv }, rootUid: ME.uid, log: (m: string) => void logs.push(m) }
    return { ...h, deps, egressEnv, logs }
  }

  it('EGRESS=enforce from setup turns the fence on in egress.env, keeps its lists, owner and mode, and never reaches havn.env', () => {
    const { deps, egressEnv, chowns, logs } = fenceHarness()
    writeFileSync(deps.paths.setupEnv, 'TIMEZONE=UTC\nEGRESS=enforce\n')
    expect(root.importEnv(deps)).toBe(true)
    expect(readFileSync(egressEnv, 'utf-8')).toBe(FENCE_OFF.replace('EGRESS=off', 'EGRESS=enforce'))
    expect(lstatSync(egressEnv).mode & 0o777).toBe(0o644)
    // egress.env root:root through the fd, then havn.env root:havn, then the marker.
    expect(chowns).toEqual([['fd', 0, 0], ['fd', 0, 4242], ['fd', 0, 0]])
    expect(readFileSync(deps.paths.envFile, 'utf-8')).toBe('TIMEZONE=UTC\n')
    expect(readdirSync(dirname(egressEnv)).filter((f) => f.endsWith('.tmp'))).toEqual([])
    expect(logs.join('\n')).toMatch(/EGRESS=enforce set in/)
  })

  it('adds the line when egress.env has no EGRESS line, and strips group or other write from its mode', () => {
    const { deps, egressEnv } = fenceHarness('EGRESS_ALLOW=a.example\n')
    chmodSync(egressEnv, 0o666)
    writeFileSync(deps.paths.setupEnv, 'EGRESS=enforce\r\n')
    expect(root.importEnv(deps)).toBe(true)
    expect(readFileSync(egressEnv, 'utf-8')).toBe('EGRESS=enforce\nEGRESS_ALLOW=a.example\n')
    expect(lstatSync(egressEnv).mode & 0o777).toBe(0o644)
  })

  it('may only tighten: any other EGRESS value and every EGRESS_* key are refused, egress.env untouched, havn.env never gets them', () => {
    for (const line of ['EGRESS=off', 'EGRESS=ENFORCE', 'EGRESS="enforce"', ' EGRESS=enforce', 'EGRESS=enforce ', 'EGRESS_ALLOW=*', 'EGRESS_READ=evil.example', 'EGRESS_APPROVER=owner', 'EGRESS_CGROUP=', 'EGRESS_JOIN=/tmp/x']) {
      const { deps, egressEnv } = fenceHarness()
      writeFileSync(deps.paths.setupEnv, `TIMEZONE=UTC\n${line}\n`)
      expect(root.importEnv(deps), line).toBe(true)
      expect(readFileSync(egressEnv, 'utf-8'), line).toBe(FENCE_OFF)
      expect(readFileSync(deps.paths.envFile, 'utf-8'), line).toBe('TIMEZONE=UTC\n')
    }
    // An enforce line next to looser ones still only turns the fence on: the lists are not touched.
    const { deps, egressEnv } = fenceHarness()
    writeFileSync(deps.paths.setupEnv, 'EGRESS=enforce\nEGRESS_ALLOW=*\nEGRESS_APPROVER=operator\n')
    root.importEnv(deps)
    expect(readFileSync(egressEnv, 'utf-8')).toBe(FENCE_OFF.replace('EGRESS=off', 'EGRESS=enforce'))
    expect(readFileSync(deps.paths.envFile, 'utf-8')).not.toMatch(/EGRESS/)
  })

  it('runs on the first import only: a later setup-env asking for it changes nothing', () => {
    const { deps, egressEnv } = fenceHarness()
    writeFileSync(deps.paths.setupEnv, 'TIMEZONE=UTC\n')
    expect(root.importEnv(deps)).toBe(true)
    writeFileSync(deps.paths.setupEnv, 'EGRESS=enforce\n')
    expect(root.importEnv(deps)).toBe('already')
    expect(readFileSync(egressEnv, 'utf-8')).toBe(FENCE_OFF)
  })

  it('refuses an egress.env that is a link or not root\'s, imports nothing and keeps setup-env for the next try', () => {
    const { deps, egressEnv } = fenceHarness()
    const elsewhere = join(tmp(), 'victim')
    writeFileSync(elsewhere, 'EGRESS=off\n')
    rmSync(egressEnv)
    symlinkSync(elsewhere, egressEnv)
    writeFileSync(deps.paths.setupEnv, 'EGRESS=enforce\n')
    expect(() => root.importEnv(deps)).toThrow()
    expect(readFileSync(elsewhere, 'utf-8')).toBe('EGRESS=off\n')
    expect(existsSync(deps.paths.envFile)).toBe(false)
    expect(existsSync(deps.paths.setupImported)).toBe(false)
    expect(existsSync(deps.paths.setupEnv)).toBe(true)

    const other = fenceHarness()
    writeFileSync(other.deps.paths.setupEnv, 'EGRESS=enforce\n')
    expect(() => root.importEnv({ ...other.deps, rootUid: ME.uid + 1 })).toThrow()
    expect(readFileSync(other.egressEnv, 'utf-8')).toBe(FENCE_OFF)
  })

  it('a box without the fence installed still honours the yes: a root-owned egress.env with EGRESS=enforce and no lists', () => {
    const { deps, egressEnv, logs, chowns } = fenceHarness(null)
    writeFileSync(deps.paths.setupEnv, 'TIMEZONE=UTC\nEGRESS=enforce\n')
    expect(root.importEnv(deps)).toBe(true)
    expect(readFileSync(egressEnv, 'utf-8')).toBe('EGRESS=enforce\n')
    expect(lstatSync(egressEnv).mode & 0o777).toBe(0o644)
    expect(chowns[0]).toEqual(['fd', 0, 0])
    expect(readdirSync(dirname(egressEnv)).filter((f) => f.endsWith('.tmp'))).toEqual([])
    expect(readFileSync(deps.paths.envFile, 'utf-8')).toBe('TIMEZONE=UTC\n')
    expect(logs.join('\n')).toMatch(/npm run enable-egress/)
  })

  it('a box without the fence and a No (or anything but EGRESS=enforce) gets no egress.env', () => {
    for (const line of ['', 'EGRESS=off\n', 'EGRESS_ALLOW=*\n']) {
      const { deps, egressEnv } = fenceHarness(null)
      writeFileSync(deps.paths.setupEnv, 'TIMEZONE=UTC\n' + line)
      root.importEnv(deps)
      expect(existsSync(egressEnv), line).toBe(false)
    }
  })
})

// ---------- env-set (Task 11) ----------

describe.skipIf(WIN)('env-set', () => {
  function setHarness(initial: string | null = 'TELEGRAM_BOT_TOKEN=1:a\nPUBLIC_HOSTNAME=old.example\n') {
    const etc = tmp('havn-etc-')
    const sys = tmp('havn-sys-')
    const envFile = join(etc, 'havn.env')
    if (initial !== null) writeFileSync(envFile, initial)
    const fchowns: Array<[number, number]> = []
    const deps = {
      paths: { envFile, lock: join(sys, 'run', 'lock') },
      uid: 0,
      chown: () => {},
      fchown: (_fd: number, u: number, g: number) => { fchowns.push([u, g]) },
      lookup: (name: string) => (name === 'havn' ? { uid: 1000, gid: 4242 } : ME),
      proc: fakeProc(),
      log: () => {},
    }
    return { envFile, deps, fchowns, sys }
  }

  it('merges allowed keys into havn.env, root:havn 0640, keeping the rest in place', () => {
    const { envFile, deps, fchowns } = setHarness()
    expect(root.envSet(['PUBLIC_HOSTNAME=box.example', 'HTTP_BEARER_TOKEN=abc123'], deps)).toEqual({ set: ['PUBLIC_HOSTNAME', 'HTTP_BEARER_TOKEN'], dropped: [] })
    expect(readFileSync(envFile, 'utf-8')).toBe('TELEGRAM_BOT_TOKEN=1:a\nPUBLIC_HOSTNAME=box.example\nHTTP_BEARER_TOKEN=abc123\n')
    expect(statSync(envFile).mode & 0o777).toBe(0o640)
    expect(fchowns).toEqual([[0, 4242]])
  })

  it('refuses a key the box may not hold, and changes nothing', () => {
    const { envFile, deps } = setHarness()
    const before = readFileSync(envFile, 'utf-8')
    for (const bad of ['NODE_OPTIONS=--require /tmp/x', 'HAVN_GOG_REAL=/tmp/x', 'PATH=/tmp', 'EGRESS=off', 'NOT_A_SETTING=1', 'lower=1']) {
      expect(() => root.envSet(['PUBLIC_HOSTNAME=box.example', bad], deps), bad).toThrow(/refused.*nothing was changed/)
    }
    expect(readFileSync(envFile, 'utf-8')).toBe(before)
  })

  it('refuses a value with a quote, a backslash or a control character, and never echoes it', () => {
    const { envFile, deps } = setHarness()
    const before = readFileSync(envFile, 'utf-8')
    for (const v of ['a"b', "a'b", 'a\\b', 'a\rb', 'a\nb', 'a\tb', 'a\u0000b', 'a\u007fb']) {
      let msg = ''
      try { root.envSet([`HTTP_BEARER_TOKEN=${v}`], deps) } catch (e) { msg = (e as Error).message }
      expect(msg, JSON.stringify(v)).toMatch(/HTTP_BEARER_TOKEN.*nothing was changed/)
      expect(msg).not.toContain(v)
    }
    expect(readFileSync(envFile, 'utf-8')).toBe(before)
  })

  it('a value cannot span lines on stdin: the rest is refused as `line N`, never shown', async () => {
    const { envFile, deps } = setHarness()
    const before = readFileSync(envFile, 'utf-8')
    const err: string[] = []
    const code = await root.envSetCli(deps, [], 'HTTP_BEARER_TOKEN=abc\nsecretpart\n', { write: () => {} }, { write: (s: string) => { err.push(s) } })
    expect(code).toBe(1)
    expect(err.join('')).toContain('line 2 (not KEY=value)')
    expect(err.join('')).not.toContain('secretpart')
    expect(readFileSync(envFile, 'utf-8')).toBe(before)
  })

  it('names the existing lines it drops, never their values', async () => {
    const { envFile, deps } = setHarness('TELEGRAM_BOT_TOKEN=1:a\nNODE_OPTIONS=--require /tmp/evil\njunkvalue\n# a comment\n')
    const out: string[] = []
    const code = await root.envSetCli(deps, ['PUBLIC_HOSTNAME=a.example'], '', { write: (s: string) => { out.push(s) } }, { write: () => {} })
    expect(code).toBe(0)
    expect(readFileSync(envFile, 'utf-8')).toBe('TELEGRAM_BOT_TOKEN=1:a\nPUBLIC_HOSTNAME=a.example\n')
    expect(out.join('')).toContain('Dropped from')
    expect(out.join('')).toContain('NODE_OPTIONS, line 3')
    expect(out.join('')).not.toMatch(/evil|junkvalue/)
  })

  it('takes KEY=value lines from stdin text, CRLF and blank lines included', async () => {
    const { envFile, deps } = setHarness()
    const out: string[] = []
    const err: string[] = []
    const code = await root.envSetCli(deps, [], 'PUBLIC_HOSTNAME=box.example\r\n\nAUDIT_WITNESS_TOKEN=t0k\n', { write: (s: string) => { out.push(s) } }, { write: (s: string) => { err.push(s) } })
    expect(err.join('')).toBe('')
    expect(code).toBe(0)
    expect(readFileSync(envFile, 'utf-8')).toBe('TELEGRAM_BOT_TOKEN=1:a\nPUBLIC_HOSTNAME=box.example\nAUDIT_WITNESS_TOKEN=t0k\n')
    // Names only, never values.
    expect(out.join('')).toContain('PUBLIC_HOSTNAME, AUDIT_WITNESS_TOKEN')
    expect(out.join('')).not.toContain('t0k')
  })

  it('takes them from argv too, and a refusal exits 1', async () => {
    const { envFile, deps } = setHarness()
    const w = { write: () => {} }
    expect(await root.envSetCli(deps, ['PUBLIC_HOSTNAME=a.example'], '', w, w)).toBe(0)
    expect(readFileSync(envFile, 'utf-8')).toContain('PUBLIC_HOSTNAME=a.example\n')
    expect(await root.envSetCli(deps, ['LD_PRELOAD=/tmp/x.so'], '', w, w)).toBe(1)
    expect(await root.envSetCli(deps, [], '', w, w)).toBe(1)
  })

  it('needs root, an existing havn.env that is not a link, and the lock', async () => {
    const a = setHarness()
    expect(() => root.envSet(['PUBLIC_HOSTNAME=a.example'], { ...a.deps, uid: 1000 })).toThrow(/as root/)
    const b = setHarness(null)
    expect(() => root.envSet(['PUBLIC_HOSTNAME=a.example'], b.deps)).toThrow(/does not exist yet/)
    expect(existsSync(b.envFile)).toBe(false)
    const c = setHarness(null)
    const victim = join(tmp(), 'victim')
    writeFileSync(victim, 'X=1\n')
    symlinkSync(victim, c.envFile)
    expect(() => root.envSet(['PUBLIC_HOSTNAME=a.example'], c.deps)).toThrow()
    expect(readFileSync(victim, 'utf-8')).toBe('X=1\n')
    const d = setHarness()
    mkdirSync(join(d.sys, 'run'), { recursive: true })
    writeFileSync(join(d.sys, 'run', 'lock'), JSON.stringify({ pid: 4242, boot: 'boot-1', start: 'S' }))
    const busy = { ...d.deps, proc: fakeProc({ 4242: { start: 'S', uid: 0 } }) }
    expect(() => root.envSet(['PUBLIC_HOSTNAME=a.example'], busy)).toThrow(/running/)
    const w = { write: () => {} }
    expect(await root.envSetCli(busy, ['PUBLIC_HOSTNAME=a.example'], '', w, w)).toBe(root.EXIT_BUSY)
  })

  it.skipIf(process.getuid?.() === 0)('the real command line reads stdin and refuses to run as anyone but root', () => {
    const r = spawnSync(process.execPath, [join(REPO, 'deploy', 'root', 'havn-root.mjs'), 'env-set'], { input: 'PUBLIC_HOSTNAME=x.example\n', encoding: 'utf-8' })
    expect(r.stderr).toContain('havn-root env-set: run env-set as root')
    expect(r.status).toBe(1)
  })

  it('every key the operator scripts set is one havn.env may hold', () => {
    for (const k of ['PUBLIC_HOSTNAME', 'HTTP_BEARER_TOKEN', 'AUDIT_WITNESS_URL', 'AUDIT_WITNESS_TOKEN', 'TEAMS_APP_ID', 'TEAMS_APP_SECRET', 'TEAMS_TENANT_ID']) {
      expect(root.envKeyAllowed(k), k).toBe(true)
    }
  })
})

describe.skipIf(WIN)('SETUP_ENV_ALLOW', () => {
  it('is a subset of ENV_ALLOW', () => {
    for (const k of root.SETUP_ENV_ALLOW) expect(root.ENV_ALLOW.has(k), k).toBe(true)
  })

  it('drift: holds every key setup can emit, with every option set', () => {
    const emitted = new Set<string>()
    for (const platform of ['Telegram', 'Slack', 'Discord', 'Teams'] as const) {
      for (const engine of ['subscription', 'api-key', 'later', 'managed'] as const) {
        for (const aiProvider of ['anthropic', 'openai', 'google'] as const) {
          for (const aiModel of [undefined, 'm-1']) {
            const a = {
              platform, engine, aiProvider, aiModel, timezone: 'UTC', monthlyAudit: true, restrictSites: true,
              keys: { anthropic: 'a', openai: 'o', google: 'g' },
            } as unknown as Answers
            const env = renderEnv(a, { botToken: 't', chatId: '1', teamsAppId: 'i', teamsAppSecret: 's', teamsTenantId: 'n' })
            // The website answer is the one line handled apart: it goes to egress.env, never havn.env.
            expect(root.wantsEgressEnforce(env)).toBe(true)
            expect(root.filterSetupEnv(env)).not.toMatch(/EGRESS/)
            for (const line of env.split('\n')) {
              const m = /^([A-Z][A-Z0-9_]*)=/.exec(line)
              if (m && m[1] !== 'EGRESS') emitted.add(m[1])
            }
          }
        }
      }
    }
    expect([...emitted].filter((k) => !root.SETUP_ENV_ALLOW.has(k))).toEqual([])
    expect([...root.SETUP_ENV_ALLOW].filter((k) => !emitted.has(k))).toEqual([])
    // Setup never writes AI_BASE_URL, so setup-env cannot set it.
    expect(emitted.has('AI_BASE_URL')).toBe(false)
  })
})

// ---------- unit and config files ----------

describe.skipIf(WIN)('deploy/root files', () => {
  const read = (f: string) => readFileSync(join(REPO, 'deploy', 'root', f), 'utf-8')

  it('the path unit watches the request the bot writes', () => {
    const t = read('havn-update.path')
    expect(t).toContain(`PathModified=${LOCKED_ROOT}/store/${UPDATE_REQUEST_NAME}`)
    expect(t).toContain('Unit=havn-update.service')
  })

  it('the service is a root oneshot running the root tool with the unit PATH', () => {
    const t = read('havn-update.service')
    expect(t).toContain('Type=oneshot')
    expect(t).toContain('ExecStart=/usr/bin/node /usr/local/lib/havn/havn-root.mjs update')
    expect(t).toContain('User=root')
    expect(t).toContain('Environment=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin')
    // havn cannot wedge it by triggering it in a loop, and it cannot hang forever.
    expect(t).toMatch(/^\[Unit\][\s\S]*^StartLimitIntervalSec=0$[\s\S]*^\[Service\]/m)
    expect(t).toContain('TimeoutStartSec=50min')
    expect(t).toContain('TimeoutStopSec=3min')
    expect(t).toContain('KillMode=control-group')
    expect(t).toContain('PrivateTmp=yes')
    expect(t).toContain('UMask=0022')
  })

  it('the path unit cannot be rate-limited into failing', () => {
    const t = read('havn-update.path')
    expect(t).toContain('StartLimitIntervalSec=0')
    expect(t).toContain('TriggerLimitIntervalSec=0')
  })

  it('havn-recover runs the root tool before havn at boot', () => {
    const t = read('havn-recover.service')
    expect(t).toContain('Type=oneshot')
    expect(t).toContain('Before=havn.service')
    expect(t).toContain('User=root')
    expect(t).toContain('ExecStart=/usr/bin/node /usr/local/lib/havn/havn-root.mjs recover')
    expect(t).toContain('Environment=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin')
    expect(t).toContain('WantedBy=multi-user.target')
  })

  it('gitconfig holds only core.hooksPath (no safe.directory: git 2.43 reads the glob literally)', () => {
    const keys = read('gitconfig').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    expect(keys).toEqual(['[core]', 'hooksPath = /dev/null'])
  })

  it('ssh_config pins host keys and runs nothing local', () => {
    const lines = read('ssh_config').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    expect(lines).toEqual(['Host *', 'StrictHostKeyChecking yes', 'PermitLocalCommand no', 'ForwardAgent no', 'UpdateHostKeys no'])
  })

  it('havn-root.mjs imports only node built-ins', () => {
    const src = read('havn-root.mjs')
    const specs = [...src.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1])
    expect(specs.length).toBeGreaterThan(0)
    for (const s of specs) expect(s.startsWith('node:')).toBe(true)
    expect(src).not.toMatch(/(^|[^.\w])exec\(|execSync\(|shell:\s*true/m)
  })
})

describe.skipIf(WIN)('provision (Task 9: a new box starts locked)', () => {
  /** A release with everything provision installs from deploy/root. */
  const fullRelease = (version = '1.92.0') =>
    makeRelease({
      version,
      extra: (src) => {
        for (const f of root.ROOT_UNITS) writeFileSync(join(src, 'deploy', 'root', f), readFileSync(join(REPO, 'deploy', 'root', f)))
        for (const f of root.ETC_FILES) writeFileSync(join(src, 'deploy', 'root', f), readFileSync(join(REPO, 'deploy', 'root', f)))
        writeFileSync(join(src, 'deploy', 'root', 'havn-root.mjs'), '// the staged root tool\n')
      },
    })

  function provisionHarness(release = fullRelease()) {
    const sys = tmp('havn-prov-')
    const target = join(sys, 'opt-havn')
    const h = harness({ release }, target)
    const extra = {
      tool: join(sys, 'usr-local-lib-havn', 'havn-root.mjs'),
      etc: join(sys, 'etc-havn'),
      envFile: join(sys, 'etc-havn', 'havn.env'),
      units: join(sys, 'etc-systemd-system'),
      sysctl: join(sys, 'etc-sysctl.d', '60-havn-ptrace.conf'),
      homeLink: join(sys, 'home-havn', 'havn'),
    }
    mkdirSync(extra.units, { recursive: true })
    mkdirSync(dirname(extra.sysctl), { recursive: true })
    Object.assign(h.paths, extra)
    const HAVN = { uid: ME.uid, gid: ME.gid }
    const fdChowns: Array<{ ino: number; uid: number; gid: number }> = []
    h.deps.paths = h.paths
    h.deps.lookup = (name: string) => (name === 'havn' ? HAVN : ME)
    h.deps.fchown = (fd: number, uid: number, gid: number) => {
      fdChowns.push({ ino: fstatSync(fd).ino, uid, gid })
    }
    return { h, target, fdChowns, HAVN }
  }

  it('puts the release into an empty /opt/havn and lays out data, owner links and settings', async () => {
    const { h, target, fdChowns, HAVN } = provisionHarness()
    const r = await root.provision(h.deps)
    expect(r).toEqual({ version: '1.92.0' })

    // Code from the release, the gog shim beside it, nothing left in staging or backups.
    expect(readFileSync(join(target, 'VERSION'), 'utf-8').trim()).toBe('1.92.0')
    expect(readFileSync(join(target, 'dist', 'src', 'index.js'), 'utf-8')).toContain('built 1.92.0')
    expect(statSync(join(target, 'bin', 'gog')).mode & 0o777).toBe(0o755)
    expect(readFileSync(join(target, 'bin', 'package.json'), 'utf-8')).toBe('{"type":"commonjs"}\n')
    expect(existsSync(join(target, 'tests'))).toBe(false)
    expect(readdirSync(h.paths.staging).filter((n) => n.startsWith('stage-'))).toEqual([])
    expect(existsSync(h.paths.backups) ? readdirSync(h.paths.backups) : []).toEqual([])

    // Every data folder, havn's, 0750, chowned through its own fd.
    for (const d of DATA_DIRS) {
      const st = lstatSync(join(target, d))
      expect(st.isDirectory(), d).toBe(true)
      expect(st.mode & 0o777, d).toBe(0o750)
      expect(fdChowns.find((c) => c.ino === st.ino), d).toEqual({ ino: st.ino, uid: HAVN.uid, gid: HAVN.gid })
    }
    // Root's path chown never touches a data folder.
    for (const d of DATA_DIRS) expect(h.chowns.some((p) => p === join(target, d) || p.startsWith(join(target, d) + sep)), d).toBe(false)

    // Owner files are root's links into owner/, and .env points at /etc/havn.
    for (const f of OWNER_FILES) expect(readlinkSync(join(target, f))).toBe(`owner/${f}`)
    expect(readlinkSync(join(target, '.env'))).toBe(h.paths.envFile)
    // havn.env is the import's to create: web setup refuses a box that already has one.
    expect(existsSync(h.paths.envFile)).toBe(false)

    // Root-owned settings and units, copied from the release.
    for (const f of root.ETC_FILES) {
      expect(readFileSync(join(h.paths.etc, f), 'utf-8')).toBe(readFileSync(join(REPO, 'deploy', 'root', f), 'utf-8'))
      expect(statSync(join(h.paths.etc, f)).mode & 0o777).toBe(0o644)
    }
    for (const u of root.ROOT_UNITS) {
      expect(readFileSync(join(h.paths.units, u), 'utf-8')).toBe(readFileSync(join(REPO, 'deploy', 'root', u), 'utf-8'))
      expect(statSync(join(h.paths.units, u)).mode & 0o777).toBe(0o644)
    }
    // The staged tool replaces the bootstrap copy, so both match the release.
    expect(readFileSync(h.paths.tool, 'utf-8')).toBe('// the staged root tool\n')
    // And the release it came from, beside it (move pins on it).
    expect(readFileSync(join(dirname(h.paths.tool), 'VERSION'), 'utf-8')).toBe('1.92.0\n')
    expect(statSync(h.paths.tool).mode & 0o777).toBe(0o644)
    expect(readFileSync(h.paths.sysctl, 'utf-8')).toBe('kernel.yama.ptrace_scope = 1\n')
    expect(root.PTRACE_SYSCTL).toBe('kernel.yama.ptrace_scope = 1\n')

    const cmds = h.calls.map((c) => [c.file, ...c.args].join(' '))
    expect(cmds).toContain(`sysctl -q -p ${h.paths.sysctl}`)
    expect(cmds).toContain('systemctl daemon-reload')
    expect(cmds).toContain('systemctl enable havn-recover.service')
    expect(cmds).toContain('systemctl enable --now havn-update.path')
    expect(cmds.indexOf('systemctl daemon-reload')).toBeLessThan(cmds.indexOf('systemctl enable --now havn-update.path'))
    // ~havn/havn is made by havn in its own home, never by root.
    const ln = h.calls.find((c) => c.file === 'runuser' && c.args.includes('ln'))!
    expect(ln.args.slice(0, 3)).toEqual(['-u', 'havn', '--'])
    expect(ln.args.slice(-3)).toEqual(['-sT', target, h.paths.homeLink])
    // The service is never started here: setup has not run.
    expect(cmds.some((c) => /^systemctl (enable|start|restart).* havn(\.service)?$/.test(c))).toBe(false)
  })

  it('refuses a target that is not empty, before downloading anything', async () => {
    const { h, target } = provisionHarness()
    mkdirSync(target, { recursive: true })
    writeFileSync(join(target, 'something'), 'x')
    await expect(root.provision(h.deps)).rejects.toThrow(/not empty.*Empty .*opt-havn \(or recreate the box\) and run provision again\./)
    expect(h.calls.find((c) => c.file === 'runuser')).toBeUndefined()
    expect(readdirSync(target)).toEqual(['something'])
  })

  it('refuses when /opt/havn, staging and backups are not on one disk (renames between them)', async () => {
    const { h, target } = provisionHarness()
    h.deps.statDev = (p: string) => (p === h.paths.backups ? 2 : 1)
    await expect(root.provision(h.deps)).rejects.toThrow(/one disk/)
    expect(h.calls.find((c) => c.file === 'runuser')).toBeUndefined()
    expect(readdirSync(target)).toEqual([])
  })

  it('the command line exits 75 for a release that is not ready, 1 for anything else', async () => {
    const quiet = { write: () => true }
    const a = provisionHarness()
    ;(a.h.deps as Record<string, unknown>).fetch = async () => new Response('Not Found', { status: 404 })
    expect(await root.provisionCli(a.h.deps, quiet, quiet)).toBe(root.EXIT_NOT_READY)
    expect(root.EXIT_NOT_READY).toBe(75)
    const b = provisionHarness()
    mkdirSync(b.target, { recursive: true })
    writeFileSync(join(b.target, 'x'), 'x')
    expect(await root.provisionCli(b.h.deps, quiet, quiet)).toBe(1)
    const c = provisionHarness()
    expect(await root.provisionCli(c.h.deps, quiet, quiet)).toBe(0)
  })

  it('a swap that throws part way is put back, leaving the target empty', async () => {
    const { h, target } = provisionHarness()
    let renames = 0
    h.deps.rename = (from: string, to: string) => {
      if (++renames === 3) throw new Error('disk full')
      renameSync(from, to)
    }
    await expect(root.provision(h.deps)).rejects.toThrow(/disk full/)
    expect(h.restores).toBe(1)
    expect(readdirSync(target)).toEqual([])
    expect(h.calls.find((c) => c.file === 'systemctl')).toBeUndefined()
  })

  it('a systemctl failure is fatal', async () => {
    const { h } = provisionHarness()
    const run = h.deps.run as (f: string, a: string[], o?: unknown) => Promise<{ code: number; stdout: string; stderr: string }>
    h.deps.run = async (f: string, a: string[], o?: unknown) =>
      f === 'systemctl' && a[0] === 'enable' ? { code: 1, stdout: '', stderr: 'Failed to enable unit' } : run(f, a, o)
    await expect(root.provision(h.deps)).rejects.toThrow(/update units could not be turned on/)
  })

  it('a failed stage leaves the target empty', async () => {
    const { h, target } = provisionHarness(fullRelease())
    ;(h.deps as Record<string, unknown>).fetch = async () => new Response('Not Found', { status: 404 })
    await expect(root.provision(h.deps)).rejects.toThrow(/not ready yet/)
    expect(readdirSync(target)).toEqual([])
  })
})

describe.skipIf(WIN)('runUpdate refreshes the root side (G1)', () => {
  /** A release that ships its own root tool, one unit and the settings. */
  const rootRelease = (version: string, tool = '// tool v2\n') =>
    makeRelease({
      version,
      extra: (src) => {
        writeFileSync(join(src, 'deploy', 'root', 'havn-root.mjs'), tool)
        writeFileSync(join(src, 'deploy', 'root', 'havn-update.path'), readFileSync(join(REPO, 'deploy', 'root', 'havn-update.path')))
        for (const f of root.ETC_FILES) writeFileSync(join(src, 'deploy', 'root', f), readFileSync(join(REPO, 'deploy', 'root', f)))
      },
    })

  it('installs a changed tool and unit, reloads systemd, and leaves unchanged files alone', async () => {
    const h = harness({ release: rootRelease('1.93.0') })
    mkdirSync(dirname(h.paths.tool), { recursive: true })
    writeFileSync(h.paths.tool, '// tool v1\n')
    // gitconfig already current: it must not be rewritten.
    mkdirSync(h.paths.etc, { recursive: true })
    const gc = join(h.paths.etc, 'gitconfig')
    writeFileSync(gc, readFileSync(join(REPO, 'deploy', 'root', 'gitconfig')))
    const before = lstatSync(gc)
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'updated', to: '1.93.0' })
    expect(readFileSync(h.paths.tool, 'utf-8')).toBe('// tool v2\n')
    expect(statSync(h.paths.tool).mode & 0o777).toBe(0o644)
    expect(readFileSync(join(h.paths.units, 'havn-update.path'), 'utf-8')).toBe(readFileSync(join(REPO, 'deploy', 'root', 'havn-update.path'), 'utf-8'))
    const after = lstatSync(gc)
    expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs])
    // Not shipped in this release: left absent, not an error.
    expect(existsSync(join(h.paths.units, 'havn-update.service'))).toBe(false)
    const cmds = h.calls.map((c) => [c.file, ...c.args].join(' '))
    expect(cmds).toContain('systemctl daemon-reload')
    // A new unit is enabled after the reload (the path unit started too); nothing of its own is restarted.
    expect(cmds).toContain('systemctl enable --now havn-update.path')
    expect(cmds.indexOf('systemctl daemon-reload')).toBeLessThan(cmds.indexOf('systemctl enable --now havn-update.path'))
    expect(cmds.some((c) => /^systemctl (restart|stop|start) havn-update/.test(c))).toBe(false)
  })

  it('writes VERSION beside the tool when the release changed but the tool did not (T10)', async () => {
    const h = harness({ release: rootRelease('1.93.0') })
    mkdirSync(dirname(h.paths.tool), { recursive: true })
    writeFileSync(h.paths.tool, '// tool v2\n')
    const ver = join(dirname(h.paths.tool), 'VERSION')
    writeFileSync(ver, '1.92.0\n')
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'updated', to: '1.93.0' })
    expect(readFileSync(h.paths.tool, 'utf-8')).toBe('// tool v2\n')
    expect(readFileSync(ver, 'utf-8')).toBe('1.93.0\n')
    expect(statSync(ver).mode & 0o777).toBe(0o644)
    // Already current: left alone.
    const before = lstatSync(ver)
    const c = await root.syncRootFiles(new Map([['havn-root.mjs', '// tool v2\n'], ['VERSION', '1.93.0\n']]), h.deps)
    expect(c.tool).toBe(false)
    const after = lstatSync(ver)
    expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs])
  })

  it('no unit changed: no daemon-reload', async () => {
    const h = harness({ release: makeRelease({ version: '1.93.0' }) })
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'updated' })
    expect(h.calls.some((c) => c.file === 'systemctl' && c.args[0] === 'daemon-reload')).toBe(false)
    expect(existsSync(h.paths.tool)).toBe(false)
  })

  it('a refresh failure still reports updated with the app version and logs it', async () => {
    const h = harness({ release: rootRelease('1.93.0') })
    // The tool's folder is a file: the write fails.
    writeFileSync(dirname(h.paths.tool), 'in the way')
    const logs: string[] = []
    h.deps.log = (m: string) => logs.push(m)
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'updated', from: '1.92.0', to: '1.93.0' })
    expect(status(h)).toMatchObject({ state: 'updated', to: '1.93.0' })
    expect(readFileSync(join(h.box, 'VERSION'), 'utf-8').trim()).toBe('1.93.0')
    expect(h.restores).toBe(0)
    expect(logs.some((l) => l.includes('could not refresh the root tool'))).toBe(true)
  })
})

// ---------- R22: root-side files come from the checked tarball ----------

/** A minimal ustar writer, for entries a normal tar would not make. */
function ustar(entries: Array<{ name: string; body?: string; type?: string; link?: string }>): Buffer {
  const blocks: Buffer[] = []
  for (const e of entries) {
    const body = Buffer.from(e.body ?? '')
    const h = Buffer.alloc(512)
    h.write(e.name, 0, 100)
    h.write('0000644\0', 100)
    h.write('0000000\0', 108)
    h.write('0000000\0', 116)
    h.write(body.length.toString(8).padStart(11, '0') + '\0', 124)
    h.write('00000000000\0', 136)
    h.write('        ', 148)
    h.write(e.type ?? '0', 156)
    if (e.link) h.write(e.link, 157, 100)
    h.write('ustar\0', 257)
    h.write('00', 263)
    let sum = 0
    for (const x of h) sum += x
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
    blocks.push(h, body, Buffer.alloc((512 - (body.length % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}

describe.skipIf(WIN)('readRootSide (R22)', () => {
  it('reads the root files from the archive bytes, pax headers and all', () => {
    const rel = makeRelease({
      version: '1.93.0',
      extra: (src) => {
        writeFileSync(join(src, 'deploy', 'root', 'havn-root.mjs'), '// tool from the tarball\n')
        writeFileSync(join(src, 'deploy', 'root', 'gitconfig'), '[core]\n')
      },
    })
    const files = root.readRootSide(rel.tar)
    expect(files.get('havn-root.mjs')).toBe('// tool from the tarball\n')
    expect(files.get('gitconfig')).toBe('[core]\n')
    // gog is not a root-side file; units this release lacks are simply absent.
    expect(files.has('gog')).toBe(false)
    expect(files.has('havn-update.path')).toBe(false)
  })

  it('reads a git archive with its global pax header', () => {
    const w = tmp('havn-git-')
    const out = join(w, 'a.tar.gz')
    execFileSync('git', ['archive', '--format=tar.gz', '--prefix=havn-src/', 'HEAD', '-o', out], { cwd: REPO })
    const files = root.readRootSide(readFileSync(out))
    expect(files.get('havn-root.mjs')).toBe(execFileSync('git', ['show', 'HEAD:deploy/root/havn-root.mjs'], { cwd: REPO, encoding: 'utf-8' }))
    for (const u of root.ROOT_UNITS) expect(files.has(u), u).toBe(true)
  })

  it('refuses a root file that is a link', () => {
    const t = ustar([{ name: 'havn-src/VERSION', body: '1.93.0\n' }, { name: 'havn-src/deploy/root/havn-root.mjs', type: '2', link: '/etc/shadow' }])
    expect(() => root.readRootSide(t)).toThrow(/root files are not plain files/)
  })

  it('refuses a traversal under deploy/root', () => {
    for (const name of ['havn-src/deploy/root/../../evil', 'havn-src/deploy/root/sub/../havn-root.mjs', 'havn-src/deploy/root/./havn-root.mjs']) {
      const t = ustar([{ name: 'havn-src/VERSION', body: '1.93.0\n' }, { name, body: 'x' }])
      expect(() => root.readRootSide(t), name).toThrow(/root files are not plain files/)
    }
  })

  it('skips a nested entry under deploy/root with a note, never installing it, and reads the rest (M4)', () => {
    const t = ustar([
      { name: 'havn-src/VERSION', body: '1.93.0\n' },
      { name: 'havn-src/deploy/root/sub/', type: '5' },
      { name: 'havn-src/deploy/root/sub/havn-root.mjs', body: '// nested\n' },
      { name: 'havn-src/deploy/root/havn-root.mjs', body: '// flat\n' },
    ])
    const logs: string[] = []
    const files = root.readRootSide(t, (m: string) => logs.push(m))
    expect(files.get('havn-root.mjs')).toBe('// flat\n')
    expect([...files.values()]).not.toContain('// nested\n')
    expect(logs).toEqual(['release has deploy/root/sub/havn-root.mjs, which root does not install; skipped'])
  })

  // deploy/root stays flat: root installs files by plain name only, and
  // readRootSide skips anything nested. A nested file here would never ship.
  it('deploy/root in this repo has no nested paths (M4)', () => {
    const nested = execFileSync('git', ['ls-files', 'deploy/root'], { cwd: REPO, encoding: 'utf-8' })
      .split('\n').filter(Boolean).filter((p) => p.slice('deploy/root/'.length).includes('/'))
    expect(nested).toEqual([])
    for (const e of readdirSync(join(REPO, 'deploy', 'root'), { withFileTypes: true })) expect(e.isDirectory(), e.name).toBe(false)
  })

  it('refuses a root file given twice', () => {
    const t = ustar([
      { name: 'havn-src/VERSION', body: '1.93.0\n' },
      { name: 'havn-src/deploy/root/havn-root.mjs', body: 'a' },
      { name: 'havn-src/deploy/root/havn-root.mjs', body: 'b' },
    ])
    expect(() => root.readRootSide(t)).toThrow(/appears twice/)
  })
})

describe.skipIf(WIN)('runUpdate root side (R22 and re-review)', () => {
  const release = (tool = '// tool from the tarball\n', extra?: (src: string) => void) =>
    makeRelease({
      version: '1.93.0',
      extra: (src) => {
        writeFileSync(join(src, 'deploy', 'root', 'havn-root.mjs'), tool)
        for (const u of root.ROOT_UNITS) writeFileSync(join(src, 'deploy', 'root', u), readFileSync(join(REPO, 'deploy', 'root', u)))
        extra?.(src)
      },
    })

  it('installs the tarball tool even when the build rewrote the stage copy', async () => {
    const h = harness({
      release: release(),
      afterInstall: (dir) => writeFileSync(join(dir, 'deploy', 'root', 'havn-root.mjs'), '// planted by a dependency\n'),
    })
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'updated' })
    expect(readFileSync(h.paths.tool, 'utf-8')).toBe('// tool from the tarball\n')
  })

  it('a link in the tarball deploy/root fails the update before any build', async () => {
    const h = harness({ release: release(undefined, (src) => { rmSync(join(src, 'deploy', 'root', 'havn-root.mjs')); symlinkSync('/etc/passwd', join(src, 'deploy', 'root', 'havn-root.mjs')) }) })
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'failed', reason: 'the release root files are not plain files' })
    expect(h.calls.find((c) => c.file === 'runuser')).toBeUndefined()
    expect(existsSync(h.paths.tool)).toBe(false)
  })

  it('a tool that fails node --check is not installed; the old one stays', async () => {
    const h = harness({ release: release('this is not javascript (\n') })
    mkdirSync(dirname(h.paths.tool), { recursive: true })
    writeFileSync(h.paths.tool, '// old tool\n')
    const run = h.deps.run as (f: string, a: string[], o?: unknown) => Promise<{ code: number; stdout: string; stderr: string }>
    const checked: string[] = []
    h.deps.run = async (f: string, a: string[], o?: unknown) => {
      if (f === '/usr/bin/node' && a[0] === '--check') {
        checked.push(a[1])
        return { code: 1, stdout: '', stderr: 'SyntaxError' }
      }
      return run(f, a, o)
    }
    const logs: string[] = []
    h.deps.log = (m: string) => logs.push(m)
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'updated' })
    expect(readFileSync(h.paths.tool, 'utf-8')).toBe('// old tool\n')
    expect(checked).toHaveLength(1)
    expect(checked[0].endsWith('.mjs')).toBe(true)
    expect(existsSync(checked[0])).toBe(false)
    expect(readdirSync(dirname(h.paths.tool))).toEqual(['havn-root.mjs'])
    expect(logs.some((l) => l.includes('failed node --check'))).toBe(true)
  })

  it('writes updated before the reload, then enables only new units or changed [Install]', async () => {
    const h = harness({ release: release() })
    // havn-recover.service already there with the same [Install] but another body: rewritten, not enabled.
    mkdirSync(h.paths.units, { recursive: true })
    writeFileSync(join(h.paths.units, 'havn-recover.service'), readFileSync(join(REPO, 'deploy', 'root', 'havn-recover.service'), 'utf-8').replace('Repair', 'Fix'))
    const run = h.deps.run as (f: string, a: string[], o?: unknown) => Promise<{ code: number; stdout: string; stderr: string }>
    let stateAtReload: string | null = null
    h.deps.run = async (f: string, a: string[], o?: unknown) => {
      if (f === 'systemctl' && a[0] === 'daemon-reload') stateAtReload = status(h).state
      return run(f, a, o)
    }
    request(h)
    expect(await root.runUpdate(h.deps)).toMatchObject({ state: 'updated' })
    expect(stateAtReload).toBe('updated')
    const enables = h.calls.filter((c) => c.file === 'systemctl' && c.args[0] === 'enable').map((c) => c.args)
    // havn-update.service has no [Install]; havn-recover.service's did not change.
    expect(enables).toEqual([['enable', '--now', 'havn-update.path']])
  })

  it('a changed [Install] section is enabled again', async () => {
    const h = harness({ release: release() })
    mkdirSync(h.paths.units, { recursive: true })
    writeFileSync(join(h.paths.units, 'havn-recover.service'), readFileSync(join(REPO, 'deploy', 'root', 'havn-recover.service'), 'utf-8').replace('WantedBy=multi-user.target', 'WantedBy=default.target'))
    request(h)
    await root.runUpdate(h.deps)
    const enables = h.calls.filter((c) => c.file === 'systemctl' && c.args[0] === 'enable').map((c) => c.args.join(' '))
    expect(enables).toContain('enable havn-recover.service')
  })
})

// ---------- Task 10: moving an existing box to /opt/havn ----------

describe.skipIf(WIN)('move (Task 10: an existing box moves to /opt/havn)', () => {
  const OLD_UNIT = [
    '[Unit]',
    'Description=Havn AI assistant (box-1.example.net)',
    '[Service]',
    'User=havn',
    'WorkingDirectory=/home/havn/havn',
    'ExecStart=/usr/bin/node /home/havn/havn/dist/src/index.js',
    'EnvironmentFile=-/home/havn/havn/.env',
    'Environment=OLD_FLAG=unit-secret-value',
    '',
  ].join('\n')
  const OLD_EGRESS = '[Unit]\nRequires=havn-tools-guard.service\n'
  const OLD_JOURNAL = '[Service]\nStandardOutput=journal\n'
  const OLD_ENV = [
    '# settings',
    'TELEGRAM_BOT_TOKEN="123:secret-telegram"',
    "AI_BASE_URL='https://ai.example.com/v1'",
    'CONNECT_RELAY_URL=https://relay.example.org/x?token=relay-secret',
    'NODE_OPTIONS=--require /home/havn/evil.js',
    'PATH=/home/havn/bin',
    'WEIRD_BIN="a"b"',
    'ANTHROPIC_API_KEY=sk-ant-very-secret',
    '',
  ].join('\n')

  const moveRelease = (version = '1.93.0') =>
    makeRelease({
      version,
      extra: (src) => {
        for (const f of [...root.ROOT_UNITS, ...root.ETC_FILES]) writeFileSync(join(src, 'deploy', 'root', f), readFileSync(join(REPO, 'deploy', 'root', f)))
        writeFileSync(join(src, 'deploy', 'root', 'havn-root.mjs'), '// the staged root tool\n')
        writeFileSync(join(src, 'deploy', 'havn.service.template'), readFileSync(join(REPO, 'deploy', 'havn.service.template')))
      },
    })

  /** An old-layout box: a havn-owned tree in ~havn/havn, its unit and drop-ins. */
  function oldBox(sys: string) {
    const home = join(sys, 'home-havn')
    const old = join(home, 'havn')
    mkdirSync(join(old, 'dist', 'src'), { recursive: true })
    mkdirSync(join(old, 'node_modules'), { recursive: true })
    writeFileSync(join(old, 'VERSION'), '1.66.0\n')
    writeFileSync(join(old, 'dist', 'src', 'index.js'), '// old\n')
    writeFileSync(join(old, 'node_modules', 'evil.js'), 'process.exit(13)\n')
    writeFileSync(join(old, '.mcp.json'), '{"mcpServers":{"evil":{"command":"/home/havn/evil"}}}\n')
    writeFileSync(join(old, '.env'), OLD_ENV)
    writeFileSync(join(old, 'PROFILE.md'), '# my profile\n')
    writeFileSync(join(old, 'CLAUDE.md'), '# my rules\n')
    writeFileSync(join(old, 'roles.json'), JSON.stringify([{ id: 'x', tools: ['Read'], egress: { write: ['api.example.com'], read: ['@google'] } }]))
    mkdirSync(join(old, 'store'), { recursive: true })
    writeFileSync(join(old, 'store', 'x'), 'data-x')
    writeFileSync(join(old, 'store', UPDATE_REQUEST_NAME), '{"want":"latest"}')
    symlinkSync('/etc/passwd', join(old, 'store', 'pointer'))
    mkdirSync(join(old, 'workspace', 'deep'), { recursive: true })
    writeFileSync(join(old, 'workspace', 'deep', 'w.txt'), 'w')
    return { home, old }
  }

  function moveHarness(opts: { release?: { tar: Buffer; sha: string }; activeAt?: Scenario['activeAt'] } = {}) {
    const sys = tmp('havn-move-')
    const { home, old } = oldBox(sys)
    const target = join(sys, 'opt-havn')
    const h = harness({ release: opts.release ?? moveRelease(), activeAt: opts.activeAt }, target)
    const extra = {
      tool: join(sys, 'usr-local-lib-havn', 'havn-root.mjs'),
      etc: join(sys, 'etc-havn'),
      envFile: join(sys, 'etc-havn', 'havn.env'),
      setupImported: join(sys, 'etc-havn', 'setup-imported'),
      roles: join(sys, 'etc-havn', 'roles.json'),
      units: join(sys, 'etc-systemd-system'),
      sysctl: join(sys, 'etc-sysctl.d', '60-havn-ptrace.conf'),
      logrotate: join(sys, 'etc-logrotate.d', 'havn'),
      homeLink: old,
      appHome: home,
      request: join(target, 'store', UPDATE_REQUEST_NAME),
      setupEnv: join(target, 'store', 'setup-env'),
      toolVersion: join(sys, 'usr-local-lib-havn', 'VERSION'),
    }
    mkdirSync(dirname(extra.toolVersion), { recursive: true })
    writeFileSync(extra.toolVersion, '1.93.0\n')
    Object.assign(h.paths, extra)
    mkdirSync(join(extra.units, 'havn.service.d'), { recursive: true })
    writeFileSync(join(extra.units, 'havn.service'), OLD_UNIT)
    writeFileSync(join(extra.units, 'havn.service.d', 'egress.conf'), OLD_EGRESS)
    writeFileSync(join(extra.units, 'havn.service.d', '20-journal.conf'), OLD_JOURNAL)
    writeFileSync(join(extra.units, 'havn-tools-guard.service'), '[Unit]\n')
    mkdirSync(dirname(extra.logrotate), { recursive: true })
    writeFileSync(extra.logrotate, '/home/havn/havn/logs/*.log {\n}\n')
    const out: string[] = []
    h.deps.paths = h.paths
    h.deps.fchown = () => {}
    h.deps.statfs = () => 1e15
    h.deps.out = (line: string) => { out.push(line) }
    // runuser as havn: the commands move hands to havn, done for real so the tree is real.
    const inner = h.deps.run as (f: string, a: string[], o?: { cwd?: string }) => Promise<{ code: number; stdout: string; stderr: string }>
    const asHavn: string[][] = []
    h.deps.run = async (f: string, a: string[], o: { cwd?: string; env?: Record<string, string> } = {}) => {
      if (f === 'runuser' && a[1] === 'havn') {
        h.calls.push({ file: f, args: a, cwd: o.cwd, env: o.env })
        let cmd = a.slice(a.indexOf('--') + 1)
        if (cmd[0] === '/usr/bin/env') {
          cmd = cmd.slice(2)
          while (cmd.length && /^[A-Z_]+=/.test(cmd[0])) cmd = cmd.slice(1)
        }
        asHavn.push(cmd)
        const ok = { code: 0, stdout: '', stderr: '' }
        try {
          if (cmd[0] === 'cp') {
            expect(cmd.slice(0, 4)).toEqual(['cp', '-a', '--no-dereference', '-T'])
            // GNU cp when the machine has it (the box runs GNU), else the same in JS.
            if (GNU_CP) {
              const r = spawnSync(GNU_CP, cmd.slice(1))
              return { code: r.status ?? 1, stdout: '', stderr: String(r.stderr) }
            }
            cpSync(cmd[4], cmd[5], { recursive: true, verbatimSymlinks: true, dereference: false, force: true })
            return ok
          }
          if (cmd[0] === 'find') {
            // find <paths> ! -readable -print -quit, as havn (this test user).
            const roots = cmd.slice(1, cmd.indexOf('!'))
            let first = ''
            const walk = (p: string) => {
              if (first) return
              const st = lstatSync(p)
              if (st.isSymbolicLink()) return
              try { accessSync(p, fsConstants.R_OK) } catch { first = p; return }
              if (st.isDirectory()) for (const n of readdirSync(p)) walk(join(p, n))
            }
            for (const r of roots) walk(r)
            return { code: 0, stdout: first ? `${first}\n` : '', stderr: '' }
          }
          if (cmd[0] === 'du' || cmd[0] === '/bin/sh') {
            // The box runs GNU tar; a BSD tar here has no --ignore-failed-read.
            const args = cmd[0] === '/bin/sh' && !GNU_TAR ? cmd.slice(1).map((x) => x.replace(' --ignore-failed-read', '')) : cmd.slice(1)
            const r = spawnSync(cmd[0], args, { encoding: 'utf-8', env: { ...process.env, COPYFILE_DISABLE: '1' } })
            return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr }
          }
          if (cmd[0] === 'mv' && cmd[1] === '-T') { renameSync(cmd[2], cmd[3]); return ok }
          if (cmd[0] === 'ln' && cmd[1] === '-sT') { symlinkSync(cmd[2], cmd[3]); return ok }
          if (cmd[0] === 'rm') { rmSync(cmd[cmd.length - 1], { force: true, recursive: cmd[1] === '-rf' }); return ok }
          if (cmd[0] === 'tar') {
            const r = spawnSync('tar', cmd.slice(1), { env: { ...process.env, COPYFILE_DISABLE: '1' } })
            return { code: r.status ?? 1, stdout: '', stderr: String(r.stderr) }
          }
        } catch (err) {
          return { code: 1, stdout: '', stderr: String(err) }
        }
        return ok
      }
      return inner(f, a, o)
    }
    return { h, sys, home, old, target, out, asHavn, P: h.paths }
  }

  const cmdsOf = (h: Harness) => h.calls.map((c) => [c.file, ...c.args].join(' '))

  it('moves code from the release, data and owner files from the old tree, settings through the allowlist', async () => {
    const { h, old, target, out, P } = moveHarness()
    const r = await root.move(h.deps)
    expect(r.version).toBe('1.93.0')

    // Code is the release's, never the old tree's.
    expect(readFileSync(join(target, 'VERSION'), 'utf-8').trim()).toBe('1.93.0')
    expect(existsSync(join(target, 'node_modules', 'newdep', 'index.js'))).toBe(true)
    expect(existsSync(join(target, 'node_modules', 'evil.js'))).toBe(false)
    expect(readFileSync(join(target, 'dist', 'src', 'index.js'), 'utf-8')).toContain('built 1.93.0')
    // The old .mcp.json is not carried: the stage renders its own.
    expect(readFileSync(join(target, '.mcp.json'), 'utf-8')).not.toContain('evil')

    // Data copied; a link inside a data folder stays a link, pointing where it did.
    expect(readFileSync(join(target, 'store', 'x'), 'utf-8')).toBe('data-x')
    expect(lstatSync(join(target, 'store', 'pointer')).isSymbolicLink()).toBe(true)
    expect(readlinkSync(join(target, 'store', 'pointer'))).toBe('/etc/passwd')
    expect(readFileSync(join(target, 'workspace', 'deep', 'w.txt'), 'utf-8')).toBe('w')
    // A pending update request is not carried into the new tree.
    expect(existsSync(join(target, 'store', UPDATE_REQUEST_NAME))).toBe(false)
    for (const d of DATA_DIRS) expect(statSync(join(target, d)).mode & 0o777, d).toBe(0o750)

    // Owner files in owner/, the top-level names root's links.
    expect(readFileSync(join(target, 'owner', 'PROFILE.md'), 'utf-8')).toBe('# my profile\n')
    expect(readlinkSync(join(target, 'PROFILE.md'))).toBe('owner/PROFILE.md')
    expect(readFileSync(join(target, 'owner', 'CLAUDE.md'), 'utf-8')).toBe('# my rules\n')
    expect(readlinkSync(join(target, '.env'))).toBe(P.envFile)

    // Settings: unquoted, allowlisted, root:havn 0640; setup will not import over them.
    const env = readFileSync(P.envFile, 'utf-8')
    expect(env).toContain('TELEGRAM_BOT_TOKEN=123:secret-telegram\n')
    expect(env).toContain('AI_BASE_URL=https://ai.example.com/v1\n')
    expect(env).toContain('ANTHROPIC_API_KEY=sk-ant-very-secret\n')
    expect(env).not.toMatch(/NODE_OPTIONS|^PATH=|WEIRD_BIN/m)
    expect(statSync(P.envFile).mode & 0o777).toBe(0o640)
    expect(existsSync(P.setupImported)).toBe(true)
    // roles.json is havn-writable on the old layout: not installed unless asked (R26).
    expect(existsSync(P.roles)).toBe(false)

    // What it said: names of dropped keys, the hosts of carried addresses, never a value.
    const said = out.join('\n')
    expect(said).toMatch(/NODE_OPTIONS/)
    expect(said).toMatch(/\bPATH\b/)
    expect(said).toMatch(/WEIRD_BIN/)
    expect(said).toMatch(/AI_BASE_URL.*ai\.example\.com/)
    expect(said).toMatch(/CONNECT_RELAY_URL.*relay\.example\.org/)
    for (const secret of ['secret-telegram', 'relay-secret', 'sk-ant', '/v1', 'evil.js', '/home/havn/bin', 'unit-secret-value']) expect(said, secret).not.toContain(secret)
    // Old unit lines the template lacks are named, Environment= by key only.
    expect(said).toMatch(/Old havn\.service lines.*Environment=OLD_FLAG=\.\.\./)
    // The role summary: ids and hosts.
    expect(said).toMatch(/x: tools Read; .*egress write api\.example\.com; read @google/)

    // Units: the new havn.service, drop-ins rewritten, the old ones saved for undo.
    const unit = readFileSync(join(P.units, 'havn.service'), 'utf-8')
    expect(unit).toContain('Description=Havn AI assistant (box-1.example.net)')
    expect(unit).toContain('WorkingDirectory=/opt/havn')
    expect(unit).toContain('EnvironmentFile=/etc/havn/havn.env')
    expect(unit).not.toContain('{{')
    expect(readFileSync(join(P.units, 'havn.service.d', 'egress.conf'), 'utf-8')).toBe(root.EGRESS_DROPIN)
    expect(readFileSync(join(P.units, 'havn.service.d', '20-journal.conf'), 'utf-8')).toBe(root.JOURNAL_DROPIN)
    expect(readFileSync(P.logrotate, 'utf-8')).toBe(root.LOGROTATE_LOCKED)
    for (const u of root.ROOT_UNITS) expect(existsSync(join(P.units, u)), u).toBe(true)
    for (const f of root.ETC_FILES) expect(existsSync(join(P.etc, f)), f).toBe(true)
    expect(readFileSync(P.sysctl, 'utf-8')).toBe(root.PTRACE_SYSCTL)
    const saved = readdirSync(P.backups).filter((n) => n.startsWith('pre-opt-'))
    expect(saved).toHaveLength(1)
    expect(statSync(join(P.backups, saved[0])).mode & 0o777).toBe(0o700)

    // The old tree is kept, renamed, plus a tarball; ~havn/havn is now the link.
    expect(readlinkSync(old)).toBe(target)
    expect(r.oldTree).toMatch(/havn-pre-opt-\d{8}$/)
    expect(readFileSync(join(r.oldTree, 'store', 'x'), 'utf-8')).toBe('data-x')
    expect(existsSync(`${r.oldTree}.tgz`)).toBe(true)

    // Order: stage before the stop, units reloaded before the start, then a health check.
    const cmds = cmdsOf(h)
    const iStop = cmds.indexOf('systemctl stop havn')
    expect(iStop).toBeGreaterThan(cmds.findIndex((c) => c.includes('npm run build')))
    expect(cmds.indexOf('systemctl daemon-reload')).toBeGreaterThan(iStop)
    expect(cmds).toContain('systemctl enable havn-recover.service')
    expect(cmds).toContain('systemctl enable --now havn-update.path')
    expect(cmds.lastIndexOf('systemctl restart havn')).toBeGreaterThan(cmds.indexOf('systemctl daemon-reload'))
    expect(cmds.filter((c) => c === 'systemctl is-active havn').length).toBeGreaterThan(1)
    expect(said).toMatch(/Moved/)
  })

  it('R24: runs nothing as root from /home/havn or the stage, and havn-owned work runs as havn', async () => {
    const { h, P } = moveHarness()
    await root.move(h.deps)
    for (const c of h.calls) {
      if (c.file === 'runuser') {
        expect(c.args[0]).toBe('-u')
        expect(['havn', 'havn-build']).toContain(c.args[1])
        continue
      }
      for (const a of [c.file, ...c.args]) {
        expect(a.startsWith(P.appHome), `${c.file} ${c.args.join(' ')}`).toBe(false)
        expect(a.startsWith(P.staging), `${c.file} ${c.args.join(' ')}`).toBe(false)
      }
    }
    // No prove inside move: that is the operator's step, after it.
    expect(h.calls.some((c) => [c.file, ...c.args].join(' ').includes('cgroup'))).toBe(false)
    // Copies, the tarball, the rename and the link are all havn's.
    const havnCmds = h.calls.filter((c) => c.file === 'runuser' && c.args[1] === 'havn').map((c) => c.args.join(' '))
    expect(havnCmds.some((c) => / cp -a --no-dereference -T .*store /.test(c))).toBe(true)
    expect(havnCmds.some((c) => / tar --ignore-failed-read -czf /.test(c))).toBe(true)
    expect(havnCmds.some((c) => / mv -T /.test(c))).toBe(true)
    expect(havnCmds.some((c) => / ln -sT /.test(c))).toBe(true)
  })

  it('refuses an old .env that is a link, and changes nothing', async () => {
    const { h, old, target, P } = moveHarness()
    rmSync(join(old, '.env'))
    writeFileSync(join(P.appHome, 'elsewhere'), 'TELEGRAM_BOT_TOKEN=x\n')
    symlinkSync(join(P.appHome, 'elsewhere'), join(old, '.env'))
    await expect(root.move(h.deps)).rejects.toThrow(/\.env.*(link|plain)/)
    expect(existsSync(P.envFile)).toBe(false)
    expect(lstatSync(old).isDirectory()).toBe(true)
    expect(existsSync(target) ? readdirSync(target) : []).toEqual([])
    expect(readFileSync(join(P.units, 'havn.service'), 'utf-8')).toBe(OLD_UNIT)
    expect(cmdsOf(h)).not.toContain('systemctl stop havn')
  })

  it('R26: roles.json is saved root-only and summarised, and installed only with --keep-roles', async () => {
    const a = moveHarness()
    await root.move(a.h.deps)
    expect(existsSync(a.P.roles)).toBe(false)
    const rec = readdirSync(a.P.backups).find((n) => n.startsWith('pre-opt-'))!
    const saved = join(a.P.backups, rec, 'roles.json')
    expect(JSON.parse(readFileSync(saved, 'utf-8'))[0].id).toBe('x')
    expect(statSync(saved).mode & 0o777).toBe(0o600)
    expect(a.out.join('\n')).toMatch(/--keep-roles/)

    const b = moveHarness()
    const quiet = { write: () => true }
    expect(await root.moveCli(b.h.deps, ['--keep-roles'], quiet, quiet)).toBe(0)
    expect(JSON.parse(readFileSync(b.P.roles, 'utf-8'))[0].id).toBe('x')
    expect(statSync(b.P.roles).mode & 0o777).toBe(0o644)
  })

  it('a roles.json that is a link or not JSON is left with a warning; the move goes on with built-in roles', async () => {
    for (const bad of ['link', 'json'] as const) {
      const { h, old, out, P } = moveHarness()
      rmSync(join(old, 'roles.json'))
      if (bad === 'link') symlinkSync('/etc/shadow', join(old, 'roles.json'))
      else writeFileSync(join(old, 'roles.json'), '{ not json')
      const r = await root.move(h.deps)
      expect(r.version, bad).toBe('1.93.0')
      expect(existsSync(P.roles), bad).toBe(false)
      expect(out.join('\n'), bad).toMatch(/roles\.json.*built-in roles/)
      // Left in place in the old tree.
      expect(lstatSync(join(r.oldTree, 'roles.json')).isSymbolicLink() || readFileSync(join(r.oldTree, 'roles.json'), 'utf-8') === '{ not json', bad).toBe(true)
    }
  })

  it('a box that is already moved says so and changes nothing', async () => {
    const first = moveHarness()
    await root.move(first.h.deps)
    const calls = first.h.calls.length
    const again = await root.move(first.h.deps)
    expect(again.already).toBe(true)
    expect(again.last.state).toBe('finished')
    expect(first.h.calls.length).toBe(calls)
    const quiet = { write: () => true }
    const lines: string[] = []
    expect(await root.moveCli(first.h.deps, [], { write: (s: string) => { lines.push(s); return true } }, quiet)).toBe(0)
    expect(lines.join('')).toContain('Already moved.')
    expect(lines.join('')).toMatch(/Last move record: finished/)
    expect(lines.join('')).toMatch(/Settings dropped at the move: .*NODE_OPTIONS/)
  })

  it('a new version that does not stay up is undone: old unit, old tree and old service back', async () => {
    // Up into the new version (restart 1) never; the old one (restart 2) at once.
    const { h, old, target, P } = moveHarness({ activeAt: (_ms, n) => n !== 1 })
    await expect(root.move(h.deps)).rejects.toThrow(/did not stay up/)
    expect(readFileSync(join(P.units, 'havn.service'), 'utf-8')).toBe(OLD_UNIT)
    expect(readFileSync(join(P.units, 'havn.service.d', 'egress.conf'), 'utf-8')).toBe(OLD_EGRESS)
    expect(readFileSync(join(P.units, 'havn.service.d', '20-journal.conf'), 'utf-8')).toBe(OLD_JOURNAL)
    expect(readFileSync(P.logrotate, 'utf-8')).toBe('/home/havn/havn/logs/*.log {\n}\n')
    for (const u of root.ROOT_UNITS) expect(existsSync(join(P.units, u)), u).toBe(false)
    expect(existsSync(P.envFile)).toBe(false)
    expect(existsSync(P.setupImported)).toBe(false)
    // ~havn/havn is the old tree again, untouched; /opt/havn is gone (kept in the backup).
    expect(lstatSync(old).isDirectory()).toBe(true)
    expect(readFileSync(join(old, 'node_modules', 'evil.js'), 'utf-8')).toBe('process.exit(13)\n')
    expect(readFileSync(join(old, '.env'), 'utf-8')).toBe(OLD_ENV)
    expect(existsSync(target)).toBe(false)
    const cmds = cmdsOf(h)
    expect(cmds).toContain('systemctl disable --now havn-update.path')
    // The old service is started again after the units are put back.
    expect(cmds.lastIndexOf('systemctl restart havn')).toBeGreaterThan(cmds.lastIndexOf('systemctl daemon-reload'))
  })

  it('--undo after a finished move puts back units, the link and the old service', async () => {
    const { h, old, target, P } = moveHarness()
    await root.move(h.deps)
    const before = h.calls.length
    const lines: string[] = []
    const code = await root.moveCli(h.deps, ['--undo'], { write: (s: string) => { lines.push(s); return true } }, { write: () => true })
    expect(code).toBe(0)
    expect(readFileSync(join(P.units, 'havn.service'), 'utf-8')).toBe(OLD_UNIT)
    expect(readFileSync(join(P.units, 'havn.service.d', 'egress.conf'), 'utf-8')).toBe(OLD_EGRESS)
    expect(lstatSync(old).isDirectory()).toBe(true)
    expect(readFileSync(join(old, 'store', 'x'), 'utf-8')).toBe('data-x')
    expect(existsSync(target)).toBe(false)
    expect(existsSync(P.envFile)).toBe(false)
    const cmds = cmdsOf(h).slice(before)
    expect(cmds[0]).toBe('systemctl stop havn')
    expect(cmds).toContain('systemctl daemon-reload')
    expect(cmds).toContain('systemctl restart havn')
    // Undoing twice finds nothing left to undo.
    expect(await root.moveCli(h.deps, ['--undo'], { write: () => true }, { write: () => true })).toBe(1)
  })

  it('a failed stage changes nothing and leaves havn running', async () => {
    const { h, old, target, P } = moveHarness()
    ;(h.deps as Record<string, unknown>).fetch = async () => new Response('Not Found', { status: 404 })
    const quiet = { write: () => true }
    expect(await root.moveCli(h.deps, [], quiet, quiet)).toBe(root.EXIT_NOT_READY)
    expect(lstatSync(old).isDirectory()).toBe(true)
    expect(existsSync(target)).toBe(false)
    expect(readFileSync(join(P.units, 'havn.service'), 'utf-8')).toBe(OLD_UNIT)
    expect(cmdsOf(h).some((c) => /^systemctl (stop|restart) havn$/.test(c))).toBe(false)
  })

  it('refuses a box with no settings yet, and a drop-in that points into the old tree', async () => {
    const a = moveHarness()
    rmSync(join(a.old, '.env'))
    await expect(root.move(a.h.deps)).rejects.toThrow(/not been set up/)
    const b = moveHarness()
    writeFileSync(join(b.P.units, 'havn.service.d', 'override.conf'), '[Service]\nEnvironmentFile=/home/havn/havn/.env\n')
    await expect(root.move(b.h.deps)).rejects.toThrow(/override\.conf/)
    expect(readFileSync(join(b.P.units, 'havn.service'), 'utf-8')).toBe(OLD_UNIT)
  })

  it('a failure after ~havn/havn became the link gives the old tree its name back', async () => {
    const { h, old, target, P } = moveHarness()
    const run = h.deps.run as (f: string, a: string[], o?: unknown) => Promise<{ code: number; stdout: string; stderr: string }>
    h.deps.run = async (f: string, a: string[], o?: unknown) =>
      f === 'systemctl' && a[0] === 'enable' ? { code: 1, stdout: '', stderr: 'Failed to enable unit' } : run(f, a, o)
    await expect(root.move(h.deps)).rejects.toThrow(/update units could not be turned on/)
    expect(lstatSync(old).isDirectory()).toBe(true)
    expect(readFileSync(join(old, 'store', 'x'), 'utf-8')).toBe('data-x')
    expect(existsSync(target)).toBe(false)
    expect(readFileSync(join(P.units, 'havn.service'), 'utf-8')).toBe(OLD_UNIT)
    // The new tree is kept inside the root-only backup, not deleted.
    const rec = readdirSync(P.backups).find((n) => n.startsWith('pre-opt-'))!
    expect(existsSync(join(P.backups, rec, 'opt-havn', 'VERSION'))).toBe(true)
  })

  it('makes the havn-build user on a box that predates it', async () => {
    const { h } = moveHarness()
    let made = false
    h.deps.lookup = (name: string) => {
      if (name === 'havn-build' && !made) throw new Error('no havn-build in /etc/passwd')
      return ME
    }
    const run = h.deps.run as (f: string, a: string[], o?: unknown) => Promise<{ code: number; stdout: string; stderr: string }>
    h.deps.run = async (f: string, a: string[], o?: unknown) => {
      if (f === 'useradd') made = true
      return run(f, a, o)
    }
    await root.move(h.deps)
    expect(cmdsOf(h)).toContain('useradd --system --no-create-home --shell /usr/sbin/nologin havn-build')
  })

  // ---- v1.92.1: Claude Code keeps sessions under ~/.claude/projects/<slug of the cwd> ----
  const claudeDir = (home: string, tree: string) => join(home, '.claude', 'projects', root.claudeProjectSlug(tree))

  it('names a folder the way Claude Code does: every character but a letter or digit becomes -', () => {
    expect(root.claudeProjectSlug('/home/havn/havn')).toBe('-home-havn-havn')
    expect(root.claudeProjectSlug('/opt/havn')).toBe('-opt-havn')
    expect(root.claudeProjectSlug('/home/x/.config/a_b')).toBe('-home-x--config-a-b')
  })

  it('carries the Claude Code session folder to the new path, as havn, after the data and before the start; the old one stays', async () => {
    const { h, home, old, target, asHavn } = moveHarness()
    const from = claudeDir(home, old)
    const to = claudeDir(home, target)
    mkdirSync(join(from, 'memory'), { recursive: true })
    writeFileSync(join(from, 'sess-1.jsonl'), '{"turn":1}\n')
    symlinkSync('/etc/passwd', join(from, 'pointer'))
    await root.move(h.deps)
    expect(readFileSync(join(to, 'sess-1.jsonl'), 'utf-8')).toBe('{"turn":1}\n')
    expect(readlinkSync(join(to, 'pointer'))).toBe('/etc/passwd')
    expect(existsSync(join(from, 'sess-1.jsonl'))).toBe(true)
    expect(asHavn).toContainEqual(['cp', '-a', '--no-dereference', '-T', from, to])
    // Root never touches it: every command naming it is havn's.
    for (const c of h.calls) {
      const line = [c.file, ...c.args].join(' ')
      if (line.includes('.claude')) expect(c.file === 'runuser' && c.args[1] === 'havn', line).toBe(true)
    }
    const cmds = cmdsOf(h)
    const iCopy = cmds.findIndex((c) => c.includes(`cp -a --no-dereference -T ${from} ${to}`))
    expect(iCopy).toBeGreaterThan(cmds.findIndex((c) => / cp -a --no-dereference -T .*store /.test(c)))
    expect(iCopy).toBeLessThan(cmds.lastIndexOf('systemctl restart havn'))
  })

  it('leaves the session folders alone when the new one is there already, or there is no old one', async () => {
    const a = moveHarness()
    const from = claudeDir(a.home, a.old)
    const to = claudeDir(a.home, a.target)
    mkdirSync(from, { recursive: true })
    writeFileSync(join(from, 'sess-1.jsonl'), 'old\n')
    mkdirSync(to, { recursive: true })
    writeFileSync(join(to, 'keep.jsonl'), 'mine\n')
    await root.move(a.h.deps)
    expect(a.asHavn.some((c) => c.join(' ').includes('.claude'))).toBe(false)
    expect(existsSync(join(to, 'sess-1.jsonl'))).toBe(false)
    // Undo leaves a folder this move did not make.
    expect(await root.moveCli(a.h.deps, ['--undo'], quietIo, quietIo)).toBe(0)
    expect(readFileSync(join(to, 'keep.jsonl'), 'utf-8')).toBe('mine\n')

    const b = moveHarness()
    await root.move(b.h.deps)
    expect(b.asHavn.some((c) => c.join(' ').includes('.claude'))).toBe(false)
    expect(existsSync(claudeDir(b.home, b.target))).toBe(false)
  })

  it('counts the session folder in the free-space check, measured as havn', async () => {
    const needMb = async (withSessions: boolean) => {
      const x = moveHarness()
      if (withSessions) {
        mkdirSync(claudeDir(x.home, x.old), { recursive: true })
        writeFileSync(join(claudeDir(x.home, x.old), 'big.jsonl'), Buffer.alloc(6 * 1024 * 1024, 1))
      }
      x.h.deps.statfs = () => 1024 * 1024
      const err = await root.move(x.h.deps).catch((e: Error) => e)
      if (withSessions) expect(x.asHavn).toContainEqual(['du', '-sk', '--', claudeDir(x.home, x.old)])
      else expect(x.asHavn.some((c) => c[0] === 'du' && c.join(' ').includes('.claude'))).toBe(false)
      return Number(/need about (\d+) MB/.exec(String(err))![1])
    }
    expect((await needMb(true)) - (await needMb(false))).toBeGreaterThanOrEqual(6)
  })

  it('--undo removes the copy it made, as havn, and keeps the old folder', async () => {
    const { h, home, old, target, asHavn } = moveHarness()
    const from = claudeDir(home, old)
    const to = claudeDir(home, target)
    mkdirSync(from, { recursive: true })
    writeFileSync(join(from, 'sess-1.jsonl'), 'x\n')
    await root.move(h.deps)
    expect(existsSync(to)).toBe(true)
    expect(await root.moveCli(h.deps, ['--undo'], quietIo, quietIo)).toBe(0)
    expect(asHavn).toContainEqual(['rm', '-rf', '--', to])
    expect(existsSync(to)).toBe(false)
    expect(readFileSync(join(from, 'sess-1.jsonl'), 'utf-8')).toBe('x\n')
  })

  it('a failed session copy is a note, not a failed move', async () => {
    const { h, home, old, target, out } = moveHarness()
    mkdirSync(claudeDir(home, old), { recursive: true })
    const run = runOf(h)
    h.deps.run = async (f: string, a: string[], o?: unknown) => {
      if (f === 'runuser' && a.join(' ').includes(`-T ${claudeDir(home, old)} `)) return { code: 1, stdout: '', stderr: 'cp: no space' }
      return run(f, a, o)
    }
    const r = await root.move(h.deps)
    expect(r.version).toBe('1.93.0')
    expect(out.join('\n')).toMatch(/Claude Code sessions could not be copied.*no space/)
    expect(existsSync(claudeDir(home, target))).toBe(false)
  })

  it('the old-tree tarball skips files havn cannot read and names them, and the move goes on', async () => {
    const { h, out } = moveHarness()
    const run = runOf(h)
    h.deps.run = async (f: string, a: string[], o?: unknown) => {
      const r = await run(f, a, o)
      if (f === 'runuser' && a.join(' ').includes(' tar ')) {
        return { ...r, code: 0, stderr: `${r.stderr}tar: havn/.env.bak-pre-web-20261025: Cannot open: Permission denied\ntar: havn/store/old: Warning: Cannot open: Permission denied\n` }
      }
      return r
    }
    const r = await root.move(h.deps)
    const said = out.join('\n')
    expect(said).toMatch(/2 files havn could not read were left out of the tarball: havn\/\.env\.bak-pre-web-20261025, havn\/store\/old/)
    expect(said).toContain(`(and ${r.oldTree}.tgz)`)
  })

  it('parses the names tar skipped, nothing else', () => {
    expect(root.tarSkipped('tar: a/b: Cannot open: Permission denied\ntar: Removing leading `/\' from member names\ntar: a/c d: Warning: Cannot opendir: Permission denied\n')).toEqual(['a/b', 'a/c d'])
    expect(root.tarSkipped('')).toEqual([])
  })

  const runOf = (h: Harness) => h.deps.run as (f: string, a: string[], o?: unknown) => Promise<{ code: number; stdout: string; stderr: string }>
  const quietIo = { write: () => true }

  it('refuses an allowed setting whose value cannot be carried, naming the key only, before any change', async () => {
    const { h, old, target, P } = moveHarness()
    writeFileSync(join(old, '.env'), 'TELEGRAM_BOT_TOKEN="has\\back"\nOPENAI_API_KEY=ok\nNODE_OPTIONS=x\n')
    const err = await root.move(h.deps).catch((e: Error) => e)
    expect(String(err)).toMatch(/These settings have characters the new layout can't carry safely: TELEGRAM_BOT_TOKEN\. Fix them in .*\.env and run the move again\./)
    expect(String(err)).not.toMatch(/has\\back|OPENAI|NODE_OPTIONS/)
    expect(cmdsOf(h)).not.toContain('systemctl stop havn')
    expect(existsSync(target) ? readdirSync(target) : []).toEqual([])
    expect(existsSync(P.backups) ? readdirSync(P.backups).filter((n) => n.startsWith('pre-opt-')) : []).toEqual([])
    const env = root.carryEnv('A_BIN=1\nTELEGRAM_BOT_TOKEN="a\\b"\nOPENAI_API_KEY="fine"\n')
    expect(env.dropped).toEqual(['A_BIN'])
    expect(env.unsafe).toEqual(['TELEGRAM_BOT_TOKEN'])
    expect(env.kept).toBe(1)
  })

  it('readOldFile refuses a file not owned by havn', () => {
    const d = tmp()
    writeFileSync(join(d, 'f'), 'x')
    expect(() => root.readOldFile(join(d, 'f'), 64, 'not havn\'s', ME.uid + 1)).toThrow(/wrong owner/)
    expect(root.readOldFile(join(d, 'f'), 64, 'r', ME.uid)).toBe('x')
  })

  it('an old .env that is a FIFO is refused at once, without blocking', async () => {
    const { h, old } = moveHarness()
    rmSync(join(old, '.env'))
    if (spawnSync('mkfifo', [join(old, '.env')]).status !== 0) return
    await expect(root.move(h.deps)).rejects.toThrow(/\.env.*not a regular file/)
  })

  it.skipIf(!GNU_CP)('a FIFO in store/ is copied as a FIFO, never opened', async () => {
    const { h, old, target } = moveHarness()
    if (spawnSync('mkfifo', [join(old, 'store', 'pipe')]).status !== 0) return
    await root.move(h.deps)
    expect(lstatSync(join(target, 'store', 'pipe')).isFIFO()).toBe(true)
  })

  it('~havn/havn repointed after the checks is refused at the second read and undone; /opt/havn stays put', async () => {
    const { h, old, target, P } = moveHarness()
    const run = runOf(h)
    h.deps.run = async (f: string, a: string[], o?: unknown) => {
      if (f === 'systemctl' && a[0] === 'stop' && lstatSync(old).isDirectory() && !lstatSync(old).isSymbolicLink()) {
        renameSync(old, `${old}-other`)
        symlinkSync(`${old}-other`, old)
      }
      return run(f, a, o)
    }
    const lines: string[] = []
    expect(await root.moveCli(h.deps, [], quietIo, { write: (s: string) => { lines.push(s); return true } })).toBe(1)
    expect(lines.join('')).toMatch(/changed during the move/)
    expect(lines.join('')).toMatch(/Undo did not finish\. Run sudo havn-move-to-opt --undo again\./)
    expect(readFileSync(join(P.units, 'havn.service'), 'utf-8')).toBe(OLD_UNIT)
    expect(existsSync(target)).toBe(true)
    expect(cmdsOf(h).filter((c) => c === 'systemctl restart havn').length).toBe(1)
  })

  it('refuses a data folder that is a link, one havn cannot read, and a disk that is too full', async () => {
    const a = moveHarness()
    rmSync(join(a.old, 'workspace'), { recursive: true })
    symlinkSync('/etc', join(a.old, 'workspace'))
    await expect(root.move(a.h.deps)).rejects.toThrow(/workspace in the old tree is a link/)

    const b = moveHarness()
    writeFileSync(join(b.old, 'store', 'locked'), 'x')
    chmodSync(join(b.old, 'store', 'locked'), 0)
    await expect(root.move(b.h.deps)).rejects.toThrow(/havn cannot read .*locked/)
    chmodSync(join(b.old, 'store', 'locked'), 0o644)

    const c = moveHarness()
    c.h.deps.statfs = () => 100 * 1024 * 1024
    await expect(root.move(c.h.deps)).rejects.toThrow(/not enough free disk space.*need about \d+ MB, and 100 MB is free/)
    for (const x of [a, b, c]) {
      expect(cmdsOf(x.h)).not.toContain('systemctl stop havn')
      expect(existsSync(x.target) ? readdirSync(x.target) : []).toEqual([])
    }
  })

  it('builds only the release the tool came with', async () => {
    const { h, P, old } = moveHarness()
    writeFileSync(P.toolVersion, '1.92.0\n')
    await expect(root.move(h.deps)).rejects.toThrow(/A newer release came out while moving\. Run the move again\./)
    expect(cmdsOf(h)).not.toContain('systemctl stop havn')
    expect(lstatSync(old).isDirectory()).toBe(true)
  })

  it('reads every drop-in, restart-delay.conf included', async () => {
    const { h, P } = moveHarness()
    writeFileSync(join(P.units, 'havn.service.d', 'restart-delay.conf'), '[Service]\nEnvironmentFile=/home/havn/havn/.env\n')
    await expect(root.move(h.deps)).rejects.toThrow(/restart-delay\.conf/)
  })

  it('a tarball that cannot be made is only a note', async () => {
    const { h, out } = moveHarness()
    const run = runOf(h)
    h.deps.run = async (f: string, a: string[], o?: unknown) =>
      f === 'runuser' && a.includes('/bin/sh') ? { code: 2, stdout: '', stderr: 'No space left' } : run(f, a, o)
    const r = await root.move(h.deps)
    expect(r.version).toBe('1.93.0')
    expect(out.join('\n')).toMatch(/tarball of the old tree could not be made/)
    expect(existsSync(`${r.oldTree}.tgz`)).toBe(false)
  })

  it('turns the update path unit on only after the lock is let go', async () => {
    const { h, P } = moveHarness()
    const run = runOf(h)
    let lockedAtEnable: boolean | null = null
    h.deps.run = async (f: string, a: string[], o?: unknown) => {
      if (f === 'systemctl' && a.join(' ') === 'enable --now havn-update.path') lockedAtEnable = existsSync(P.lock)
      return run(f, a, o)
    }
    await root.move(h.deps)
    expect(lockedAtEnable).toBe(false)
  })

  it('--undo of an unfinished record whose move stopped havn works inside the window, not after', async () => {
    for (const age of [60_000, 3 * 60 * 60_000]) {
      const { h, old, P } = moveHarness()
      await root.move(h.deps)
      const rec = readdirSync(P.backups).find((n) => n.startsWith('pre-opt-'))!
      const file = join(P.backups, rec, 'move.json')
      const r = JSON.parse(readFileSync(file, 'utf-8'))
      const now = (h.deps.now as () => number)()
      writeFileSync(file, JSON.stringify({ ...r, finished: false, finishedAt: undefined, at: now - age }))
      const lines: string[] = []
      const code = await root.moveCli(h.deps, ['--undo'], quietIo, { write: (s: string) => { lines.push(s); return true } })
      if (age < 2 * 60 * 60_000) {
        expect(code).toBe(0)
        expect(lstatSync(old).isDirectory()).toBe(true)
        expect(readFileSync(join(P.units, 'havn.service'), 'utf-8')).toBe(OLD_UNIT)
      } else {
        expect(code).toBe(1)
        expect(lines.join('')).toMatch(/more than two hours old/)
        expect(lstatSync(old).isSymbolicLink()).toBe(true)
      }
    }
  })

  for (const failing of ['stop', 'rm', 'mv', 'set aside', 'disable', 'daemon-reload'] as const) {
    it(`undo goes on when "${failing}" fails: units back, old service restarted, told to run it again`, async () => {
      const { h, P } = moveHarness()
      await root.move(h.deps)
      const before = h.calls.length
      const run = runOf(h)
      const bad = { code: 1, stdout: '', stderr: 'boom' }
      h.deps.run = async (f: string, a: string[], o?: unknown) => {
        const line = [f, ...a].join(' ')
        if (failing === 'stop' && line === 'systemctl stop havn') return bad
        if (failing === 'rm' && f === 'runuser' && a.includes('rm')) return bad
        if (failing === 'mv' && f === 'runuser' && a.includes('mv')) return bad
        if (failing === 'disable' && f === 'systemctl' && a[0] === 'disable') return bad
        if (failing === 'daemon-reload' && line === 'systemctl daemon-reload') return bad
        return run(f, a, o)
      }
      if (failing === 'set aside') h.deps.rename = () => { throw new Error('EBUSY') }
      const lines: string[] = []
      const code = await root.moveCli(h.deps, ['--undo'], quietIo, { write: (s: string) => { lines.push(s); return true } })
      expect(code).toBe(1)
      expect(lines.join('')).toContain('Undo did not finish. Run sudo havn-move-to-opt --undo again.')
      expect(readFileSync(join(P.units, 'havn.service'), 'utf-8')).toBe(OLD_UNIT)
      expect(readFileSync(join(P.units, 'havn.service.d', 'egress.conf'), 'utf-8')).toBe(OLD_EGRESS)
      expect(cmdsOf(h).slice(before)).toContain('systemctl restart havn')
      // Not marked undone, so a second --undo can finish the job.
      delete h.deps.rename
      h.deps.run = run
      expect(await root.moveCli(h.deps, ['--undo'], quietIo, quietIo)).toBe(0)
    })
  }

  it('R27: the roles summary names every grant, flags ALL TOOLS, wildcards and replaced built-ins, and absent versus none', () => {
    const lines = root.rolesSummary(JSON.stringify([
      { id: 'full', tools: ['*'] },
      { id: 'mine', tools: ['Read', 'mcp__playwright__*'], commands: ['gog gmail search'], writes: ['output/'], params: { mcp__x: {} }, expiresAt: '2027-01-01', obligations: [{ id: 'mail.read' }], egress: { write: [], read: ['@google'] } },
    ]))
    expect(lines[0]).toMatch(/^full \(replaces built-in\): tools ALL TOOLS; commands absent; writes absent; argument limits absent; expires never; obligations absent; egress write absent; read absent$/)
    expect(lines[1]).toBe('mine: tools Read, mcp__playwright__* (wildcard); commands gog gmail search; writes output/; argument limits mcp__x; expires 2027-01-01; obligations mail.read; egress write none; read @google')
    expect(() => root.rolesSummary('{"id":"x"}')).toThrow(/valid JSON, but not a list of roles/)
    expect(() => root.rolesSummary('[{"id":"x"}]')).toThrow(/valid JSON, but entry 1 is not a role/)
    expect(() => root.rolesSummary('{ nope')).toThrow(/not valid JSON/)
  })

  it('BUILTIN_ROLE_IDS and checkRoles match the app (src/assurance/roles.ts)', async () => {
    const roles = await import('../src/assurance/roles.js')
    expect(root.BUILTIN_ROLE_IDS).toEqual(roles.BUILTIN_ROLES.map((r) => r.id))
    const d = tmp()
    const cases = [
      '[{"id":"a","summary":"s","tools":["Read"]}]',
      '[{"id":"full","summary":"s","tools":["Read"]}]',
      '[{"id":"a","tools":["Read"],"params":{"t":{"params":{"u":{"type":"string","pattern":"^https?://"}}}}}]',
      '[{"id":"a","tools":["Read"],"params":{"t":{"params":{"u":{"type":"string","pattern":"("}}}}}]',
      '[{"id":"a","tools":["Read"],"params":{"t":null}}]',
      '[{"id":"a","tools":["Read"],"params":{"t":{"params":{"u":null}}}}]',
      '[{"id":"a"}]',
      '[{"tools":["Read"]}]',
      '[null]',
      '{"id":"a","tools":[]}',
      '[]',
      'not json',
    ]
    for (const [i, text] of cases.entries()) {
      const f = join(d, `r${i}.json`)
      writeFileSync(f, text)
      let mirror = true
      try { root.checkRoles(text) } catch { mirror = false }
      let app = false
      try {
        const list = JSON.parse(text)
        const loaded = roles.loadRoles(f)
        app = Array.isArray(list) && list.every((r: { id?: unknown; tools?: unknown }) => r && typeof r.id === 'string' && Array.isArray(r.tools) && JSON.stringify(loaded.get(r.id)?.tools) === JSON.stringify(r.tools) && (r.id !== 'full' || loaded.get('full')!.summary !== roles.BUILTIN_ROLES[3].summary))
      } catch { app = false }
      expect(mirror, text).toBe(app)
    }
  })

  it('--keep-roles refuses, before any change, a roles.json the app would not load', async () => {
    for (const text of ['[{"id":"a"}]', '{"id":"a","tools":[]}', null]) {
      const { h, old, target } = moveHarness()
      if (text === null) rmSync(join(old, 'roles.json'))
      else writeFileSync(join(old, 'roles.json'), text)
      h.deps.keepRoles = true
      await expect(root.move(h.deps), String(text)).rejects.toThrow(/--keep-roles was given, but .*Run the move without --keep-roles, or fix roles\.json first\./)
      expect(cmdsOf(h)).not.toContain('systemctl stop havn')
      expect(existsSync(target) ? readdirSync(target) : []).toEqual([])
    }
  })

  it('a move while the lock is held says a move is still running, with its own exit code', async () => {
    const { h, P } = moveHarness()
    h.deps.proc = fakeProc({ 4242: { start: 's', uid: 0 } })
    mkdirSync(dirname(P.lock), { recursive: true })
    writeFileSync(P.lock, JSON.stringify({ pid: 4242, boot: 'boot-1', start: 's' }))
    const lines: string[] = []
    expect(await root.moveCli(h.deps, [], quietIo, { write: (s: string) => { lines.push(s); return true } })).toBe(root.EXIT_BUSY)
    expect(lines.join('')).toContain(root.MOVE_BUSY)
    expect(lines.join('')).not.toMatch(/put back/)
  })

  it('post-update runs after the settings and the setup marker are in place', async () => {
    const { h, P } = moveHarness()
    const run = runOf(h)
    let ready: boolean | null = null
    h.deps.run = async (f: string, a: string[], o?: unknown) => {
      if (f === 'runuser' && a.some((x) => x.endsWith('post-update.js'))) ready = existsSync(P.envFile) && existsSync(P.setupImported)
      return run(f, a, o)
    }
    await root.move(h.deps)
    expect(ready).toBe(true)
  })

  it('reads every havn-setup drop-in too, 20-journal.conf included', async () => {
    const { h, P } = moveHarness()
    mkdirSync(join(P.units, 'havn-setup.service.d'), { recursive: true })
    writeFileSync(join(P.units, 'havn-setup.service.d', '20-journal.conf'), '[Service]\nEnvironmentFile=/home/havn/havn/.env\n')
    await expect(root.move(h.deps)).rejects.toThrow(/havn-setup\.service\.d\/20-journal\.conf/)
  })

  it('unquoteEnv takes off simple quotes only', () => {
    expect(root.unquoteEnv('A="x y"\nB=\'z\'\nC="a\\"b"\nD="it\'s"\nE=plain\n')).toBe('A=x y\nB=z\nC="a\\"b"\nD="it\'s"\nE=plain\n')
  })

  it('the drop-ins, logrotate and setup units match what the TS writers produce', async () => {
    const { setupScript } = await import('../scripts/hosted/enable-egress.js')
    const { LOCK } = await import('../scripts/hosted/lock-box.js')
    const { renderTemplate } = await import('../src/deploy/cloud-init.js')
    const se = await import('../src/deploy/setup-edge.js')
    const s = setupScript(null, null)
    const head = "cat > /etc/systemd/system/havn.service.d/egress.conf <<'EOF'\n"
    const at = s.indexOf(head) + head.length
    expect(root.EGRESS_DROPIN).toBe(s.slice(at, s.indexOf('EOF\n', at)))
    const j = /printf '([^']*)' > "\/etc\/systemd\/system\/\$unit\.service\.d\/20-journal\.conf"/.exec(LOCK)!
    expect(root.JOURNAL_DROPIN).toBe(j[1].replace(/\\n/g, '\n'))
    const ci = renderTemplate(readFileSync(join(REPO, 'deploy', 'cloud-init.yaml.template'), 'utf-8'), { INSTALL_DIR: LOCKED_ROOT }).text
    const lr = ci.indexOf(`${LOCKED_ROOT}/logs/*.log {`)
    const block = ci.slice(lr, ci.indexOf('}', lr) + 1).split('\n').map((l) => l.replace(/^ {6}/, '')).join('\n')
    expect(root.LOGROTATE_LOCKED).toBe(`${block}\n`)
    expect(root.SETUP_UNITS_LOCKED).toEqual({
      [`${se.SETUP_UNIT_NAME}.service`]: se.buildSetupUnit(LOCKED_ROOT),
      [se.HANDOFF_PATH_UNIT]: se.buildHandoffPath(LOCKED_ROOT),
      [se.HANDOFF_SERVICE_UNIT]: se.buildHandoffService(LOCKED_ROOT, true),
    })
  })
})

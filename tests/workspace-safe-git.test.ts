import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { STORE_DIR } from '../src/config.js'
import {
  GIT_BIN, SAFE_GIT_OVERRIDES, SSH_KEYGEN_BIN, SSH_KEYSCAN_BIN, knownHostsPath, safeGitEnv, sshCommandFor, unsafeRepoConfig,
} from '../src/workspace/safe-git.js'
import { makeJoinIO, makeSyncIO } from '../src/workspace/io.js'

const z = (origin: string, key: string, value = '') => `${origin}\0${key}\n${value}\0`

describe('unsafeRepoConfig', () => {
  it('flags keys that can run commands', () => {
    expect(unsafeRepoConfig(z('file:.git/config', 'filter.x.clean', 'sh evil'))).toBe('filter.x.clean')
    expect(unsafeRepoConfig(z('file:/home/havn/inc', 'diff.a.textconv', 'x'))).toBe('diff.a.textconv')
    expect(unsafeRepoConfig(z('file:.git/config', 'URL.x.insteadOf', 'git@evil:'))).toBe('url.x.insteadof')
    expect(unsafeRepoConfig(z('file:.git/config', 'merge.m.driver', 'x'))).toBe('merge.m.driver')
    expect(unsafeRepoConfig(z('file:.git/config', 'remote.origin.uploadpack', 'x'))).toBe('remote.origin.uploadpack')
  })
  it('flags the widened keys', () => {
    for (const k of ['credential.https://a.b.helper', 'core.gitproxy', 'remote.o.vcs', 'gpg.ssh.program', 'gpg.program',
      'core.pager', 'pager.log', 'alias.x', 'sequence.editor', 'core.editor']) {
      expect(unsafeRepoConfig(z('file:.git/config', k, 'x'))).toBe(k.toLowerCase())
    }
  })
  it('refuses non-ssh remotes and protocol keys', () => {
    expect(unsafeRepoConfig(z('file:.git/config', 'remote.origin.url', 'ext::sh -c evil'))).toBe('remote.origin.url')
    expect(unsafeRepoConfig(z('file:.git/config', 'remote.origin.url', 'file:///etc'))).toBe('remote.origin.url')
    expect(unsafeRepoConfig(z('file:.git/config', 'remote.o.pushurl', '-oProxy=x'))).toBe('remote.o.pushurl')
    expect(unsafeRepoConfig(z('file:.git/config', 'protocol.ext.allow', 'always'))).toBe('protocol.ext.allow')
    expect(unsafeRepoConfig(z('file:.git/config', 'remote.origin.url', 'ssh://git@github.com/a/b.git'))).toBeNull()
  })
  it('passes ordinary config and command line origins', () => {
    expect(unsafeRepoConfig(z('file:.git/config', 'remote.origin.url', 'git@a:b/c.git'))).toBeNull()
    expect(unsafeRepoConfig(z('command line:', 'core.hooksPath', '/dev/null'))).toBeNull()
    expect(unsafeRepoConfig(z('command line:', 'filter.x.clean', 'y'))).toBeNull()
    expect(unsafeRepoConfig('')).toBeNull()
  })
  it('finds an offender after many junk keys', () => {
    const junk = Array.from({ length: 5000 }, (_, i) => z('file:.git/config', `junk.k${i}`, 'v')).join('')
    expect(unsafeRepoConfig(junk + z('file:.git/config', 'filter.x.clean', 'sh'))).toBe('filter.x.clean')
  })
})

describe('safe git helpers', () => {
  it('builds env and ssh command', () => {
    expect(SAFE_GIT_OVERRIDES).toContain('core.hooksPath=/dev/null')
    const env = safeGitEnv({ GIT_DIR: '/x', GIT_ASKPASS: 'a', PATH: '/bin' }, 'ssh -F /etc/havn/ssh_config')
    expect(env.GIT_CONFIG_GLOBAL).toBe('/etc/havn/gitconfig')
    expect(env.GIT_CONFIG_NOSYSTEM).toBe('1')
    expect(env.GIT_TERMINAL_PROMPT).toBe('0')
    expect(env.GIT_ALLOW_PROTOCOL).toBe('ssh')
    expect(env.GIT_PROTOCOL_FROM_USER).toBe('0')
    expect(SAFE_GIT_OVERRIDES.slice(-3)).toEqual(['protocol.allow=never', 'protocol.ssh.allow=always', 'core.gitProxy='])
    expect(env.GIT_SSH_COMMAND).toBe('ssh -F /etc/havn/ssh_config')
    expect(env.GIT_DIR).toBeUndefined()
    const e2 = safeGitEnv({ GIT_CONFIG_PARAMETERS: "'a=b'", GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'k', GIT_CONFIG_VALUE_0: 'v', PATH: '/bin' })
    expect(Object.keys(e2).filter((k) => k.startsWith('GIT_CONFIG_') && !['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'].includes(k))).toEqual([])
    expect(env.GIT_ASKPASS).toBeUndefined()
    expect(sshCommandFor('/k/key', 'github.com', '/s/kh')).toBe(
      "ssh -F '/etc/havn/ssh_config' -i '/k/key' -o IdentitiesOnly=yes -o HostName='github.com' -o UserKnownHostsFile='/s/kh'",
    )
    expect(knownHostsPath('/s')).toBe('/s/ssh/known_hosts')
  })
})

describe('makeSyncIO locked', () => {
  const REPO = { name: 'w', repo: 'git@github.com:a/b.git' }
  const BAD = z('file:.git/config', 'filter.x.clean', 'sh evil')
  const GOOD = z('file:.git/config', 'remote.origin.url', 'git@havn-ws-w:a/b.git')
  /** configs: what each successive config listing returns (string) or throws (Error). */
  const mk = (configs: Array<string | Error>) => {
    const calls: Array<{ file: string; args: string[]; env?: NodeJS.ProcessEnv; opts?: Record<string, unknown> }> = []
    let n = 0
    const run = async (file: string, args: string[], opts?: Record<string, unknown>) => {
      calls.push({ file, args, env: opts?.env as NodeJS.ProcessEnv | undefined, opts })
      if (args[0] === 'config') {
        const c = configs[Math.min(n++, configs.length - 1)]
        if (c instanceof Error) throw c
        return { stdout: c }
      }
      return { stdout: 'ok' }
    }
    return { calls, run }
  }
  const msg = 'Workspace sync refused: this repo sets filter.x.clean, which can run commands.'
  const unreadable = "Workspace sync refused: could not read this repo's settings."
  it('refuses an offending repo and logs the line', async () => {
    const { calls, run } = mk([BAD])
    const lines: string[] = []
    const io = makeSyncIO('/d', (l) => lines.push(l), { locked: true, run }, REPO)
    expect(await io.git('status')).toEqual({ ok: false, out: msg })
    expect(lines).toEqual([msg])
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ file: GIT_BIN, args: ['config', '--list', '--show-origin', '-z'] })
    expect(calls[0].opts).toMatchObject({ maxBuffer: 16 * 1024 * 1024, timeout: 20_000 })
  })
  it('fails closed when the listing throws', async () => {
    const { run } = mk([new Error('boom')])
    const lines: string[] = []
    const io = makeSyncIO('/d', (l) => lines.push(l), { locked: true, run }, REPO)
    expect(await io.git('status')).toEqual({ ok: false, out: unreadable })
    expect(lines).toEqual([unreadable])
  })
  it('never trusts partial stdout from an error', async () => {
    const err = Object.assign(new Error('maxBuffer'), { stdout: GOOD })
    const { calls, run } = mk([err])
    const io = makeSyncIO('/d', () => {}, { locked: true, run }, REPO)
    expect(await io.git('status')).toEqual({ ok: false, out: unreadable })
    expect(calls.filter((c) => c.args[0] !== 'config')).toHaveLength(0)
  })
  it('rechecks before every call', async () => {
    const a = mk([BAD, GOOD])
    const la: string[] = []
    const ioA = makeSyncIO('/d', (l) => la.push(l), { locked: true, run: a.run }, REPO)
    expect((await ioA.git('status')).ok).toBe(false)
    expect((await ioA.git('status')).ok).toBe(true)
    const b = mk([GOOD, BAD, BAD])
    const lb: string[] = []
    const ioB = makeSyncIO('/d', (l) => lb.push(l), { locked: true, run: b.run }, REPO)
    expect((await ioB.git('status')).ok).toBe(true)
    expect(await ioB.git('status')).toEqual({ ok: false, out: msg })
    expect(await ioB.git('status')).toEqual({ ok: false, out: msg })
    expect(lb).toEqual([msg])
  })
  it('runs git with overrides and ssh env', async () => {
    const { calls, run } = mk([GOOD])
    const io = makeSyncIO('/d', () => {}, { locked: true, run }, REPO)
    await io.git('status', '--short')
    const g = calls[1]
    expect(g.file).toBe(GIT_BIN)
    expect(g.args).toEqual([...SAFE_GIT_OVERRIDES.flatMap((o) => ['-c', o]), 'status', '--short'])
    expect(g.env?.GIT_SSH_COMMAND).toContain("HostName='github.com'")
    expect(g.env?.GIT_CONFIG_GLOBAL).toBe('/etc/havn/gitconfig')
  })
  it('runs plain git when unlocked', async () => {
    const { calls, run } = mk([''])
    const io = makeSyncIO('/d', () => {}, { locked: false, run })
    await io.git('status')
    expect(calls).toEqual([{ file: 'git', args: ['status'], env: undefined, opts: { cwd: '/d' } }])
  })
})

describe('makeJoinIO locked', () => {
  it('writes no ssh config and reports the alias present', () => {
    const calls: string[] = []
    const io = makeJoinIO({ locked: true, run: async (f) => { calls.push(f); return { stdout: '' } } })
    expect(io.sshConfigHas('havn-ws-x')).toBe(true)
    io.appendSshConfig('Host x\n')
    expect(calls).toEqual([])
  })
  it('ls-remote and clone use full git path, all overrides and ssh env', async () => {
    const seen: Array<{ f: string; a: string[]; env?: NodeJS.ProcessEnv }> = []
    const dir = mkdtempSync(join(tmpdir(), 'sg-'))
    try {
      const io = makeJoinIO({ locked: true, run: async (f, a, o) => { seen.push({ f, a, env: o?.env }); return { stdout: '' } } })
      const ctx = { keyPath: '/k', realHost: 'github.com' }
      await io.gitLsRemote('git@havn-ws-x:a/b.git', ctx)
      await io.gitClone('git@havn-ws-x:a/b.git', join(dir, 'c'), ctx)
      const ov = SAFE_GIT_OVERRIDES.flatMap((o) => ['-c', o])
      for (const s of seen) {
        expect(s.f).toBe(GIT_BIN)
        expect(s.a.slice(0, ov.length)).toEqual(ov)
        expect(s.env?.GIT_SSH_COMMAND).toContain("-i '/k'")
      }
      expect(seen[0].a[ov.length]).toBe('ls-remote')
      expect(seen[1].a[ov.length]).toBe('clone')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  it('keygen and keyscan by full path, known hosts under STORE_DIR/ssh', async () => {
    const seen: string[] = []
    const io = makeJoinIO({ locked: true, run: async (f) => { seen.push(f); return { stdout: 'example.test ssh-ed25519 AAAA\n' } } })
    const kp = join(mkdtempSync(join(tmpdir(), 'sg-')), 'key')
    await io.generateKey(kp, 'c')
    const host = `h${Date.now()}.example.test`
    const r = await io.ensureKnownHost(host)
    expect(r.ok).toBe(true)
    expect(seen).toEqual([SSH_KEYGEN_BIN, SSH_KEYSCAN_BIN])
    const kh = knownHostsPath(STORE_DIR)
    expect(existsSync(kh)).toBe(true)
    expect(readFileSync(kh, 'utf-8')).toContain('example.test ssh-ed25519')
    rmSync(dirname(kp), { recursive: true, force: true })
  })
})

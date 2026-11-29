import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  GIT_BIN, SAFE_GIT_OVERRIDES, knownHostsPath, safeGitEnv, sshCommandFor, unsafeRepoConfig,
} from '../src/workspace/safe-git.js'
import { makeJoinIO, makeSyncIO } from '../src/workspace/io.js'

describe('unsafeRepoConfig', () => {
  it('flags keys that can run commands', () => {
    expect(unsafeRepoConfig('file:.git/config\tfilter.x.clean=sh evil\n')).toBe('filter.x.clean')
    expect(unsafeRepoConfig('file:/home/havn/inc\tdiff.a.textconv=x\n')).toBe('diff.a.textconv')
    expect(unsafeRepoConfig('file:.git/config\tURL.x.insteadOf=git@evil:\n')).toBe('url.x.insteadof')
    expect(unsafeRepoConfig('file:.git/config\tmerge.m.driver=x\n')).toBe('merge.m.driver')
    expect(unsafeRepoConfig('file:.git/config\tremote.origin.uploadpack=x\n')).toBe('remote.origin.uploadpack')
  })
  it('passes ordinary config and command line origins', () => {
    expect(unsafeRepoConfig('file:.git/config\tremote.origin.url=git@a:b/c.git\n')).toBeNull()
    expect(unsafeRepoConfig('command line:\tcore.hooksPath=/dev/null\n')).toBeNull()
    expect(unsafeRepoConfig('command line:\tfilter.x.clean=y\n')).toBeNull()
  })
})

describe('safe git helpers', () => {
  it('builds env and ssh command', () => {
    expect(SAFE_GIT_OVERRIDES).toContain('core.hooksPath=/dev/null')
    const env = safeGitEnv({ GIT_DIR: '/x', GIT_ASKPASS: 'a', PATH: '/bin' }, 'ssh -F /etc/havn/ssh_config')
    expect(env.GIT_CONFIG_GLOBAL).toBe('/etc/havn/gitconfig')
    expect(env.GIT_CONFIG_NOSYSTEM).toBe('1')
    expect(env.GIT_TERMINAL_PROMPT).toBe('0')
    expect(env.GIT_SSH_COMMAND).toBe('ssh -F /etc/havn/ssh_config')
    expect(env.GIT_DIR).toBeUndefined()
    expect(env.GIT_ASKPASS).toBeUndefined()
    expect(sshCommandFor('/k/key', 'github.com', '/s/kh')).toBe(
      "ssh -F '/etc/havn/ssh_config' -i '/k/key' -o IdentitiesOnly=yes -o HostName='github.com' -o UserKnownHostsFile='/s/kh'",
    )
    expect(knownHostsPath('/s')).toBe('/s/ssh/known_hosts')
  })
})

describe('makeSyncIO locked', () => {
  const mk = (config: string) => {
    const calls: Array<{ file: string; args: string[]; env?: NodeJS.ProcessEnv }> = []
    const run = async (file: string, args: string[], opts?: { env?: NodeJS.ProcessEnv }) => {
      calls.push({ file, args, env: opts?.env })
      return { stdout: args[0] === 'config' ? config : 'ok' }
    }
    return { calls, run }
  }
  it('refuses an offending repo and logs the line', async () => {
    const { calls, run } = mk('file:.git/config\tfilter.x.clean=sh evil\n')
    const lines: string[] = []
    const io = makeSyncIO('/d', (l) => lines.push(l), { locked: true, run }, { name: 'w', repo: 'git@github.com:a/b.git' })
    const res = await io.git('status')
    const msg = 'Workspace sync refused: this repo sets filter.x.clean, which can run commands.'
    expect(res).toEqual({ ok: false, out: msg })
    expect(lines).toEqual([msg])
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ file: GIT_BIN, args: ['config', '--list', '--show-origin'] })
  })
  it('runs git with overrides and checks config once', async () => {
    const { calls, run } = mk('file:.git/config\tremote.origin.url=x\n')
    const io = makeSyncIO('/d', () => {}, { locked: true, run }, { name: 'w', repo: 'git@github.com:a/b.git' })
    await io.git('status', '--short')
    await io.git('fetch')
    expect(calls.filter((c) => c.args[0] === 'config')).toHaveLength(1)
    const g = calls[1]
    expect(g.file).toBe(GIT_BIN)
    expect(g.args).toEqual([...SAFE_GIT_OVERRIDES.flatMap((o) => ['-c', o]), 'status', '--short'])
    expect(g.env?.GIT_SSH_COMMAND).toContain("HostName='github.com'")
    expect(g.env?.GIT_CONFIG_GLOBAL).toBe('/etc/havn/gitconfig')
  })
  it('runs plain git when unlocked', async () => {
    const { calls, run } = mk('')
    const io = makeSyncIO('/d', () => {}, { locked: false, run })
    await io.git('status')
    expect(calls).toEqual([{ file: 'git', args: ['status'], env: undefined }])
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
  it('ls-remote uses full git path with ssh env', async () => {
    const seen: Array<{ f: string; env?: NodeJS.ProcessEnv }> = []
    const io = makeJoinIO({ locked: true, run: async (f, _a, o) => { seen.push({ f, env: o?.env }); return { stdout: '' } } })
    await io.gitLsRemote('git@havn-ws-x:a/b.git', { keyPath: '/k', realHost: 'github.com' })
    expect(seen[0].f).toBe(GIT_BIN)
    expect(seen[0].env?.GIT_SSH_COMMAND).toContain("-i '/k'")
  })
})

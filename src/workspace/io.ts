import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { PROJECT_ROOT } from '../env.js'
import { STORE_DIR } from '../config.js'
import { onLockedLayout } from '../hosted/layout.js'
import {
  GIT_BIN, SSH_KEYGEN_BIN, SSH_KEYSCAN_BIN, knownHostsPath as lockedKnownHostsPath,
  safeGitArgs, safeGitEnv, sshCommandFor, unsafeRepoConfig,
} from './safe-git.js'
import type { SyncIO } from '../sync/daily-sync.js'
import { ensureIncludeLine, hostOf, knownHostsHas } from './join.js'
import type { GitCtx } from './join.js'
import type { JoinIO } from './join.js'
import { parsePrivatePatterns } from './guards.js'

const execFileAsync = promisify(execFile)

export type ExecFn = (
  file: string,
  args: string[],
  opts?: { cwd?: string; timeout?: number; env?: NodeJS.ProcessEnv; maxBuffer?: number },
) => Promise<{ stdout: string; stderr?: string }>

export interface IODeps {
  locked?: boolean
  run?: ExecFn
  /** Locked known_hosts file; defaults to STORE_DIR/ssh/known_hosts. */
  knownHostsFile?: string
}

/** Where the sync and join code learn which key and real host a workspace uses. */
export interface SyncTarget {
  name: string
  /** The workspace's recorded repo url (its real host, not the ssh alias). */
  repo: string
}

export function keyPathFor(name: string): string {
  return resolve(homedir(), '.ssh', `havn-workspace-${name}`)
}

export function privatePatternsPath(root: string = PROJECT_ROOT): string {
  return resolve(root, 'workspaces', '.private-patterns')
}

/**
 * The private-pattern guard is the only content-level guard the owner
 * controls, and an empty pattern list turns it into a no-op. Absent and empty
 * are therefore different answers: `present` is false only when the file is
 * missing, so the caller can say so out loud instead of syncing on with the
 * guard quietly switched off.
 */
export function readPrivatePatterns(root: string = PROJECT_ROOT): { patterns: string[]; present: boolean } {
  const p = privatePatternsPath(root)
  if (!existsSync(p)) return { patterns: [], present: false }
  try {
    return { patterns: parsePrivatePatterns(readFileSync(p, 'utf-8')), present: true }
  } catch {
    return { patterns: [], present: false }
  }
}

export function makeSyncIO(dir: string, log: (line: string) => void, deps: IODeps = {}, target?: SyncTarget): SyncIO {
  const locked = deps.locked ?? onLockedLayout()
  const run: ExecFn = deps.run ?? (execFileAsync as unknown as ExecFn)
  let lastRefusal = ''
  const sshCommand = locked && target
    ? sshCommandFor(keyPathFor(target.name), hostOf(target.repo), lockedKnownHostsPath(STORE_DIR))
    : undefined
  const runGit = async (args: string[]): Promise<{ ok: boolean; out: string }> => {
    try {
      const { stdout } = locked
        ? await run(GIT_BIN, safeGitArgs(args), { cwd: dir, env: safeGitEnv(process.env, sshCommand) })
        : await run('git', args, { cwd: dir })
      return { ok: true, out: stdout }
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string }
      return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? String(err)}` }
    }
  }
  return {
    git: async (...args) => {
      if (locked) {
        let refusal: string | null = null
        try {
          const { stdout } = await run(GIT_BIN, ['config', '--list', '--show-origin', '-z'], {
            cwd: dir,
            env: safeGitEnv(process.env),
            maxBuffer: 16 * 1024 * 1024,
            timeout: 20_000,
          })
          const bad = unsafeRepoConfig(stdout)
          if (bad) refusal = `Workspace sync refused: this repo sets ${bad}, which can run commands.`
        } catch {
          refusal = "Workspace sync refused: could not read this repo's settings."
        }
        if (refusal) {
          if (refusal !== lastRefusal) log(refusal)
          lastRefusal = refusal
          return { ok: false, out: refusal }
        }
        lastRefusal = ''
      }
      return runGit(args)
    },
    readFile: (path) => {
      try {
        const buf = readFileSync(resolve(dir, path))
        // Binary sniff: a NUL byte in the first 8KB means not text.
        return buf.subarray(0, 8192).includes(0) ? null : buf.toString('utf-8')
      } catch {
        return null
      }
    },
    rebaseInProgress: () =>
      existsSync(resolve(dir, '.git', 'rebase-merge')) || existsSync(resolve(dir, '.git', 'rebase-apply')),
    fileSize: (path) => {
      try {
        return statSync(resolve(dir, path)).size
      } catch {
        return 0
      }
    },
    log,
  }
}

export function makeJoinIO(deps: IODeps = {}): JoinIO {
  const locked = deps.locked ?? onLockedLayout()
  const run: ExecFn = deps.run ?? (execFileAsync as unknown as ExecFn)
  const sshConfig = resolve(homedir(), '.ssh', 'config')
  // Our Host blocks live in their own file so they can be Included ahead of
  // whatever the owner already has in ~/.ssh/config.
  const wsConfig = resolve(homedir(), '.ssh', 'havn-workspaces.conf')
  const includeLine = 'Include ~/.ssh/havn-workspaces.conf'
  const knownHostsPath = locked ? (deps.knownHostsFile ?? lockedKnownHostsPath(STORE_DIR)) : resolve(homedir(), '.ssh', 'known_hosts')
  const sshFor = (ctx?: GitCtx): string | undefined =>
    ctx ? sshCommandFor(ctx.keyPath, ctx.realHost, knownHostsPath) : undefined
  return {
    keyExists: (keyPath) => existsSync(keyPath) && existsSync(`${keyPath}.pub`),
    generateKey: async (keyPath, comment) => {
      mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 })
      await run(locked ? SSH_KEYGEN_BIN : 'ssh-keygen', ['-t', 'ed25519', '-N', '', '-C', comment, '-f', keyPath])
    },
    readPublicKey: (keyPath) => readFileSync(`${keyPath}.pub`, 'utf-8'),
    sshConfigHas: (alias) => locked || (existsSync(wsConfig) && readFileSync(wsConfig, 'utf-8').includes(`Host ${alias}\n`)),
    appendSshConfig: (block) => {
      if (locked) return
      mkdirSync(dirname(wsConfig), { recursive: true, mode: 0o700 })
      appendFileSync(wsConfig, block, { mode: 0o600 })
      chmodSync(wsConfig, 0o600)
      const existing = existsSync(sshConfig) ? readFileSync(sshConfig, 'utf-8') : ''
      const next = ensureIncludeLine(existing, includeLine)
      if (next !== existing) writeFileSync(sshConfig, next, { mode: 0o600 })
    },
    ensureKnownHost: async (host) => {
      try {
        const existing = existsSync(knownHostsPath) ? readFileSync(knownHostsPath, 'utf-8') : ''
        if (knownHostsHas(existing, host)) return { ok: true }

        const appendLines = async (lines: string[]) => {
          if (lines.length === 0) return
          mkdirSync(dirname(knownHostsPath), { recursive: true, mode: 0o700 })
          const body = lines.map((l) => l.trimEnd()).join('\n') + '\n'
          if (!existsSync(knownHostsPath)) writeFileSync(knownHostsPath, '', { mode: 0o600 })
          appendFileSync(knownHostsPath, body, { mode: 0o600 })
          chmodSync(knownHostsPath, 0o600)
        }

        if (host === 'github.com') {
          // GitHub publishes its host keys, so this pins them instead of
          // trusting whatever the first SSH connection happens to offer.
          const res = await fetch('https://api.github.com/meta', { signal: AbortSignal.timeout(10_000) })
          if (!res.ok) return { ok: false, message: `GitHub meta API returned ${res.status}` }
          const meta = (await res.json()) as { ssh_keys?: string[] }
          const keys = meta.ssh_keys ?? []
          if (keys.length === 0) return { ok: false, message: 'GitHub meta API returned no ssh_keys' }
          await appendLines(keys.map((k) => `github.com ${k}`))
          return { ok: true }
        }

        // Any other host: trust-on-first-use via ssh-keyscan.
        const { stdout } = await run(locked ? SSH_KEYSCAN_BIN : 'ssh-keyscan', ['-T', '10', host])
        const lines = stdout.split('\n').filter((l) => l.trim() !== '' && !l.trim().startsWith('#'))
        if (lines.length === 0) return { ok: false, message: `ssh-keyscan returned no keys for ${host}` }
        await appendLines(lines)
        return { ok: true, message: 'host key accepted on first use; verify it if the host is not yours' }
      } catch (err) {
        const message = err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')
          ? 'timed out fetching GitHub host keys'
          : (err instanceof Error ? err.message : String(err))
        return { ok: false, message }
      }
    },
    gitLsRemote: async (url, ctx) => {
      try {
        const args = ['ls-remote', '--exit-code', '--', url, 'HEAD']
        if (locked) await run(GIT_BIN, safeGitArgs(args), { timeout: 30_000, env: safeGitEnv(process.env, sshFor(ctx)) })
        else await run('git', args, { timeout: 30_000 })
        return true
      } catch {
        return false
      }
    },
    gitClone: async (url, dir, ctx) => {
      try {
        mkdirSync(dirname(dir), { recursive: true })
        const args = ['clone', '--', url, dir]
        const { stdout } = locked
          ? await run(GIT_BIN, safeGitArgs(args), { timeout: 120_000, env: safeGitEnv(process.env, sshFor(ctx)) })
          : await run('git', args, { timeout: 120_000 })
        return { ok: true, out: stdout }
      } catch (err) {
        const e = err as { stderr?: string }
        return { ok: false, out: e.stderr ?? String(err) }
      }
    },
    gitConfig: async (dir, key, value) => {
      if (locked) await run(GIT_BIN, safeGitArgs(['config', key, value]), { cwd: dir, env: safeGitEnv(process.env) })
      else await run('git', ['config', key, value], { cwd: dir })
    },
    readManifest: (dir) => {
      try {
        return readFileSync(resolve(dir, 'WORKSPACE.md'), 'utf-8')
      } catch {
        return null
      }
    },
    dirExists: (dir) => existsSync(resolve(dir, '.git')),
  }
}

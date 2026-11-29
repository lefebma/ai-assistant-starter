import { join } from 'node:path'
import { GITCONFIG_FILE, SSH_CONFIG_FILE } from '../hosted/layout.js'

export const GIT_BIN = '/usr/bin/git'
export const SSH_KEYGEN_BIN = '/usr/bin/ssh-keygen'
export const SSH_KEYSCAN_BIN = '/usr/bin/ssh-keyscan'

/** `-c` pairs that beat any file config: they switch off everything git can run. */
export const SAFE_GIT_OVERRIDES: readonly string[] = [
  'core.hooksPath=/dev/null',
  'core.fsmonitor=',
  'core.sshCommand=ssh',
  'credential.helper=',
  'diff.external=',
  'core.attributesFile=/dev/null',
  'commit.gpgSign=false',
  'gpg.program=',
  'core.askPass=',
]

export function knownHostsPath(storeDir: string): string {
  return join(storeDir, 'ssh', 'known_hosts')
}

function shq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

export function sshCommandFor(keyPath: string, realHost: string, knownHosts: string): string {
  return [
    'ssh',
    '-F', shq(SSH_CONFIG_FILE),
    '-i', shq(keyPath),
    '-o', 'IdentitiesOnly=yes',
    '-o', `HostName=${shq(realHost)}`,
    '-o', `UserKnownHostsFile=${shq(knownHosts)}`,
  ].join(' ')
}

export function safeGitEnv(base: NodeJS.ProcessEnv, sshCommand?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base }
  for (const k of ['GIT_DIR', 'GIT_EXEC_PATH', 'GIT_CONFIG', 'GIT_ASKPASS']) delete env[k]
  env.GIT_CONFIG_GLOBAL = GITCONFIG_FILE
  env.GIT_CONFIG_NOSYSTEM = '1'
  env.GIT_TERMINAL_PROMPT = '0'
  if (sshCommand) env.GIT_SSH_COMMAND = sshCommand
  return env
}

export function safeGitArgs(args: string[]): string[] {
  return [...SAFE_GIT_OVERRIDES.flatMap((o) => ['-c', o]), ...args]
}

const OFFENDING = [
  /^filter\..+/,
  /^merge\..+\.driver$/,
  /^diff\..+\.textconv$/,
  /^diff\..+\.command$/,
  /^remote\..+\.uploadpack$/,
  /^remote\..+\.receivepack$/,
  /^url\..+\.insteadof$/,
  /^url\..+\.pushinsteadof$/,
]

/** First key in `git config --list --show-origin` output that can run commands, or null. */
export function unsafeRepoConfig(listOutput: string): string | null {
  for (const line of listOutput.split('\n')) {
    const tab = line.indexOf('\t')
    if (tab < 0) continue
    const origin = line.slice(0, tab)
    if (origin.startsWith('command line:')) continue
    const kv = line.slice(tab + 1)
    const eq = kv.indexOf('=')
    const key = (eq < 0 ? kv : kv.slice(0, eq)).trim().toLowerCase()
    if (OFFENDING.some((re) => re.test(key))) return key
  }
  return null
}

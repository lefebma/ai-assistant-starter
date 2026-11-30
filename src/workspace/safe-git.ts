import { posix } from 'node:path'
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
  'protocol.allow=never',
  'protocol.ssh.allow=always',
  'core.gitProxy=',
]

/** Locked layout only, so a Linux path on every platform. */
export function knownHostsPath(storeDir: string): string {
  return posix.join(storeDir, 'ssh', 'known_hosts')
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
  for (const k of ['GIT_DIR', 'GIT_EXEC_PATH', 'GIT_CONFIG', 'GIT_ASKPASS', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT']) delete env[k]
  for (const k of Object.keys(env)) if (/^GIT_CONFIG_(KEY|VALUE)_/.test(k)) delete env[k]
  env.GIT_CONFIG_GLOBAL = GITCONFIG_FILE
  env.GIT_CONFIG_NOSYSTEM = '1'
  env.GIT_TERMINAL_PROMPT = '0'
  env.GIT_ALLOW_PROTOCOL = 'ssh'
  env.GIT_PROTOCOL_FROM_USER = '0'
  if (sshCommand) env.GIT_SSH_COMMAND = sshCommand
  return env
}

export function safeGitArgs(args: string[]): string[] {
  return [...SAFE_GIT_OVERRIDES.flatMap((o) => ['-c', o]), ...args]
}

/** Keys a workspace clone may carry. Anything else in a repo's own config is refused. */
const ALLOWED: RegExp[] = [
  /^core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf|eol|quotepath)$/,
  /^remote\.[^.\s]+\.(fetch|push|prune|tagopt)$/,
  /^branch\..+\.(remote|merge|rebase)$/,
  /^user\.(name|email)$/,
  /^pull\.(rebase|ff)$/,
  /^push\.(default|autosetupremote)$/,
  /^init\.defaultbranch$/,
  /^fetch\.prune$/,
  /^gc\.auto$/,
  /^extensions\.objectformat$/,
]

const URL_KEY = /^remote\.[^.\s]+\.(url|pushurl)$/

/** Only ssh://host/path or scp-style user@host:path, with a host that starts alphanumeric. */
function sshOnlyUrl(v: string): boolean {
  if (/^ssh:\/\/([^@/\s]+@)?[A-Za-z0-9][A-Za-z0-9.-]*(:\d+)?\/\S*$/.test(v)) return true
  return /^[A-Za-z0-9._-]+@[A-Za-z0-9][A-Za-z0-9.-]*:[^\s:]\S*$/.test(v) && !v.startsWith('-')
}

/**
 * First key in `git config --list --show-origin -z` output that is not
 * on the allowlist, or null. Records are origin NUL key LF value NUL; a key with no
 * value has no LF. Entries from the command line never count.
 */
export function unsafeRepoConfig(listOutput: string): string | null {
  const parts = listOutput.split('\0')
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (parts[i].startsWith('command line:') || parts[i] === `file:${GITCONFIG_FILE}`) continue
    const entry = parts[i + 1]
    const nl = entry.indexOf('\n')
    const key = (nl < 0 ? entry : entry.slice(0, nl)).trim().toLowerCase()
    if (URL_KEY.test(key)) {
      if (!sshOnlyUrl(nl < 0 ? '' : entry.slice(nl + 1))) return key
    } else if (!ALLOWED.some((re) => re.test(key))) return key
  }
  return null
}

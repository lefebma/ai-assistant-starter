/**
 * Running something on a hosted box as havn, from the operator's machine.
 *
 * havn has no ssh login (lock-box, card #308): a tool running as havn could
 * otherwise add a key to its own authorized_keys and get a shell outside the
 * egress fence. So every operator script goes in as havn-admin and drops to
 * havn with sudo. The script goes on stdin: ssh joins its arguments into one
 * remote command line, which loses quoting.
 */
import { spawnSync, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from 'node:child_process'

export const SSH_OPTS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10']

/** ssh arguments that run stdin as a bash script, as havn, in havn's home. */
export function asHavnArgs(host: string): string[] {
  return [...SSH_OPTS, `havn-admin@${host}`, 'cd / && sudo -n -u havn -H -- bash -c "cd ~ && exec bash -s"']
}

/** Run `script` on the box as havn. */
export function runAsHavn(host: string, script: string, opts: Omit<SpawnSyncOptionsWithStringEncoding, 'encoding' | 'input'> = {}): SpawnSyncReturns<string> {
  return spawnSync('ssh', asHavnArgs(host), { ...opts, encoding: 'utf-8', input: script })
}

/**
 * Run as root on the box (card #308): prints `locked` when the box runs the
 * root-owned layout, `old` otherwise. It looks only at root-owned state,
 * never at ~havn/havn, which havn could remove or repoint: /opt/havn/dist a
 * real folder of root's, and /etc/havn/havn.env a regular file of root's.
 * stat does not follow a final link, so a link in either place reads as old.
 * Output is captured and compared, no pipes; LC_ALL=C keeps stat's file
 * kind in English whatever the box's locale.
 */
export function layoutProbe(dist = '/opt/havn/dist', envFile = '/etc/havn/havn.env'): string {
  return `set -u
export LC_ALL=C
d=$(stat -c '%u %F' -- ${dist} 2>/dev/null || true)
e=$(stat -c '%u %F' -- ${envFile} 2>/dev/null || true)
case "$d|$e" in
  "0 directory|0 regular file"|"0 directory|0 regular empty file") echo locked ;;
  *) echo old ;;
esac
`
}
export const LAYOUT_PROBE = layoutProbe()

export type BoxLayout = 'locked' | 'old'

/** The probe's answer, or null when it did not run or said something else. */
export function parseLayout(code: number, out: string): BoxLayout | null {
  if (code !== 0) return null
  const w = out.trim().split('\n').pop()?.trim()
  return w === 'locked' || w === 'old' ? w : null
}

/**
 * Values an operator script sends to a box's settings (card #308): one line
 * each, in a strict shape, checked before anything is sent. env-set refuses
 * quotes and control characters too; this refuses them earlier and plainer.
 */
export const SETTING_TOKEN = /^[A-Za-z0-9._-]+$/
export const SETTING_URL = /^https:\/\/[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?(?::\d{1,5})?(?:\/[A-Za-z0-9._~/-]*)?$/

/** Throws a plain reason, never the value, when `value` is not the shape `kind` needs. */
export function checkSetting(name: string, value: string, kind: 'token' | 'url'): void {
  const ok = kind === 'token' ? SETTING_TOKEN.test(value) : SETTING_URL.test(value)
  if (!ok) throw new Error(`${name} is not a plain ${kind === 'token' ? 'token (letters, digits, dot, dash, underscore)' : 'https:// address (host and an optional path, no spaces)'}; nothing was sent`)
}

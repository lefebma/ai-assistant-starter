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
 * Output is captured and compared, no pipes.
 */
export function layoutProbe(dist = '/opt/havn/dist', envFile = '/etc/havn/havn.env'): string {
  return `set -u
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

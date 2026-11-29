/**
 * Move an existing hosted box to the root-owned layout in /opt/havn (card
 * #308). Run from your own machine, not on the box:
 *
 *   npm run move-to-opt -- <ip-or-host>
 *
 * Old boxes run from /home/havn/havn, a tree the assistant owns and could have
 * changed. This puts them on the locked layout without root ever running
 * anything from that tree:
 *
 * 1. Checks that havn-admin can sudo (npm run split-admin first).
 * 2. Proves the egress fence holds before the move (npm run enable-egress
 *    --prove). A box where it does not hold is left alone: the check after the
 *    move would prove nothing.
 * 3. Sends a bootstrap over `ssh havn-admin sudo -n bash -s`: it downloads the
 *    latest release (the same fetch_root_tool cloud-init runs: sha256sum -c,
 *    then only deploy/root/havn-root.mjs), links
 *    /usr/local/sbin/havn-move-to-opt to a two-line wrapper and runs
 *    `havn-root.mjs move`. That builds the release, stops the assistant,
 *    copies its data across as havn, writes the new unit and starts it. A
 *    failure there is undone on the box.
 * 4. Proves egress again, now on the moved box. If it does not hold, runs
 *    `havn-move-to-opt --undo`, which puts the old units, the old tree and the
 *    old service back.
 * 5. Confirms havn is active and /home/havn/havn links to /opt/havn.
 *
 * The old tree is kept, renamed to /home/havn/havn-pre-opt-<date>, with a
 * tarball beside it. Nothing here prints a setting's value. Safe to re-run: a
 * moved box says "Already moved."
 */
import { spawnSync } from 'node:child_process'
import { FETCH_ROOT_TOOL } from '../../src/deploy/cloud-init.js'
import { SSH_OPTS } from './box-ssh.js'
import { PROVE } from './enable-egress.js'

export const WRAPPER = '/usr/local/sbin/havn-move-to-opt'
export const WRAPPER_TARGET = '/usr/local/lib/havn/move-to-opt'
export const UNDO = `sudo -n ${WRAPPER} --undo`
const EXIT_NOT_READY = 75

export const BOOTSTRAP = `set -euo pipefail
${FETCH_ROOT_TOOL}
rc=0
fetch_root_tool || rc=$?
if [ "$rc" -eq 75 ]; then echo "The latest release could not be downloaded or did not match its checksum." >&2; exit 75; fi
[ "$rc" -eq 0 ] || { echo "The root tool could not be installed." >&2; exit 1; }
printf '#!/bin/sh\\nexec /usr/bin/node /usr/local/lib/havn/havn-root.mjs move "$@"\\n' > ${WRAPPER_TARGET}.new
chown root:root ${WRAPPER_TARGET}.new
chmod 0755 ${WRAPPER_TARGET}.new
mv -f ${WRAPPER_TARGET}.new ${WRAPPER_TARGET}
ln -sfn ${WRAPPER_TARGET} ${WRAPPER}
exec ${WRAPPER}
`

export const CHECK = `set -u
a=$(systemctl is-active havn 2>/dev/null || true)
l=$(readlink /home/havn/havn 2>/dev/null || true)
echo "havn: $a"
if [ "$l" = /opt/havn ]; then echo "/home/havn/havn: links to /opt/havn"; else echo "/home/havn/havn: NOT a link to /opt/havn"; fi
[ "$a" = active ] && [ "$l" = /opt/havn ] && echo MOVE_OK
`

export type Ssh = (user: string, host: string, command: string, stdin?: string) => { ok: boolean; code: number; out: string }
export interface Io { log: (m: string) => void; warn: (m: string) => void; write: (s: string) => void }

/** ssh as given; stderr goes straight to the terminal. Keepalives, since the build takes minutes. */
export const realSsh: Ssh = (user, host, command, stdin) => {
  const r = spawnSync('ssh', [...SSH_OPTS, '-o', 'ServerAliveInterval=30', `${user}@${host}`, command], {
    input: stdin,
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'inherit'],
    maxBuffer: 16 * 1024 * 1024,
  })
  return { ok: r.status === 0, code: r.status ?? 1, out: r.stdout ?? '' }
}

/** The whole run. Returns the exit code. */
export function moveToOpt(host: string, ssh: Ssh = realSsh, io: Io = { log: console.log, warn: console.error, write: (s) => process.stdout.write(s) }): number {
  const asRoot = (script: string) => {
    const r = ssh('havn-admin', host, 'sudo -n bash -s', script)
    io.write(r.out)
    return r
  }
  const undo = (why: string): number => {
    io.warn(`${why} Putting the old install back.`)
    const u = ssh('havn-admin', host, UNDO)
    io.write(u.out)
    if (u.ok) io.warn(`Put back: ${host} runs the old install again. Nothing else needs doing before you look into it.`)
    else io.warn(`Putting it back failed. ssh havn-admin@${host} and run: sudo ${WRAPPER} --undo`)
    return 1
  }

  io.log(`== 1. check havn-admin on ${host}`)
  if (!ssh('havn-admin', host, 'sudo -n true').ok) {
    io.warn(`havn-admin cannot sudo on ${host}. Run npm run split-admin -- ${host} first. Nothing was changed.`)
    return 1
  }

  io.log('== 2. egress holds before the move')
  if (!asRoot(PROVE).ok) {
    io.warn(`Egress does not hold on ${host} yet, so a check after the move would prove nothing. Run npm run enable-egress -- ${host}, restart havn, and npm run enable-egress -- ${host} --prove first. Nothing was changed.`)
    return 1
  }

  io.log('== 3. move to /opt/havn (builds the latest release first; this takes a few minutes)')
  const m = asRoot(BOOTSTRAP)
  if (!m.ok) {
    if (m.code === EXIT_NOT_READY) {
      io.warn('The latest release is not ready yet. Nothing was changed. Try again in a few minutes.')
      return EXIT_NOT_READY
    }
    io.warn(`The move did not finish on ${host}; see the lines above for what was put back.`)
    return 1
  }
  const already = m.out.split('\n').includes('Already moved.')

  if (!already) {
    io.log('== 4. egress holds after the move')
    if (!asRoot(PROVE).ok) return undo(`Egress does not hold on ${host} after the move.`)
  }

  io.log('== 5. verify')
  const c = asRoot(CHECK)
  if (!c.out.includes('MOVE_OK')) {
    if (already) {
      io.warn(`${host} was already moved, but the check failed; see the lines above. Nothing was changed.`)
      return 1
    }
    return undo(`The moved box on ${host} did not pass the final check.`)
  }
  io.log(`Done. ${host} runs from /opt/havn. Logs: ssh havn-admin@${host} journalctl -u havn`)
  return 0
}

export function main(argv: string[]): void {
  const host = argv[0]
  if (!host || host.startsWith('-')) {
    console.error('Usage: npm run move-to-opt -- <ip-or-host>')
    process.exit(2)
  }
  process.exit(moveToOpt(host))
}

if (process.argv[1]?.match(/move-to-opt\.(ts|js)$/)) main(process.argv.slice(2))

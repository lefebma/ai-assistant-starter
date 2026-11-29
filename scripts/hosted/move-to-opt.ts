/**
 * Move an existing hosted box to the root-owned layout in /opt/havn (card
 * #308). Run from your own machine, not on the box:
 *
 *   npm run move-to-opt -- <ip-or-host> [--keep-roles]
 *
 * Old boxes run from /home/havn/havn, a tree the assistant owns and could have
 * changed. This puts them on the locked layout without root ever running
 * anything from that tree:
 *
 * 1. Checks that havn-admin can sudo (npm run split-admin first) and that
 *    the box is locked (npm run lock-box first): the check after the move
 *    needs sshd to refuse havn, so an unlocked box would only be moved and
 *    put back.
 * 2. Proves the egress fence holds before the move (npm run enable-egress
 *    --prove). A box where it does not hold is left alone: the check after the
 *    move would prove nothing.
 * 3. Sends a bootstrap over `ssh havn-admin sudo -n bash -s`: it downloads the
 *    latest release (the same fetch_root_tool cloud-init runs: sha256sum -c,
 *    then only deploy/root/havn-root.mjs and VERSION), links
 *    /usr/local/sbin/havn-move-to-opt to a two-line wrapper and runs
 *    `havn-root.mjs move` as its own systemd unit, so a dropped connection
 *    cannot stop it. That builds the release, stops the assistant, copies its
 *    data across as havn, writes the new unit and starts it. A failure there
 *    is undone on the box. roles.json is saved and shown, and installed only
 *    with --keep-roles.
 * 4. Proves egress again, now on the moved box, also on a rerun that finds it
 *    already moved. If it does not hold, runs `havn-move-to-opt --undo`, which
 *    puts the old units, the old tree and the old service back (the box
 *    refuses once the move is two hours old).
 * 5. Confirms havn is active, runs from /opt/havn, and /home/havn/havn links
 *    there.
 *
 * The old tree is kept, renamed to /home/havn/havn-pre-opt-<date>, with a
 * tarball beside it. Nothing here prints a setting's value. Safe to re-run: a
 * moved box says "Already moved."
 */
import { spawnSync } from 'node:child_process'
import { FETCH_ROOT_TOOL } from '../../src/deploy/cloud-init.js'
import { SSH_OPTS } from './box-ssh.js'
import { PROVE } from './enable-egress.js'
import { CHECK as LOCK_CHECK } from './lock-box.js'

export const WRAPPER = '/usr/local/sbin/havn-move-to-opt'
export const WRAPPER_TARGET = '/usr/local/lib/havn/move-to-opt'
export const UNDO = `sudo -n ${WRAPPER} --undo`
const EXIT_NOT_READY = 75
/** The box's `move` exit code when a move (or update) already holds its lock (EXIT_BUSY in havn-root.mjs). */
export const EXIT_BUSY = 73
export const BUSY = 'A move is still running on this box. Wait a few minutes and run move-to-opt again.'
/** ssh's own exit code when the connection failed or dropped. */
const SSH_LOST = 255
const LOST = 'Connection lost. The move may still be running on the box. Run move-to-opt again in a few minutes.'

/** The only option the box's move takes from here. */
export type MoveOptions = { keepRoles?: boolean }

/**
 * Installs the root tool and its wrapper, then runs the move as its own
 * transient systemd unit, so a dropped ssh session cannot stop it halfway
 * and its output stays in the journal (journalctl -u havn-move-<time>).
 * systemd-run --wait returns the move's exit code; the output is printed
 * from the journal once it is done. Its own /tmp (PrivateTmp), so nothing
 * havn left in /tmp is seen by the move, and UMask 0022 for what it creates.
 * Hosted boxes run Ubuntu 24.04 (systemd 255), which has --wait and --collect.
 */
export function bootstrap(opts: MoveOptions = {}): string {
  const args = opts.keepRoles ? ' --keep-roles' : ''
  return `set -euo pipefail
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
UNIT="havn-move-$(date +%s)"
rc=0
echo "Running the move as $UNIT (journalctl -u $UNIT); building the release takes a few minutes."
systemd-run --unit="$UNIT" --collect --wait --quiet -p StandardOutput=journal -p StandardError=journal -p PrivateTmp=yes -p UMask=0022 ${WRAPPER}${args} || rc=$?
journalctl --sync 2>/dev/null || true
journalctl -u "$UNIT" -o cat --no-pager 2>/dev/null || true
exit "$rc"
`
}
export const BOOTSTRAP = bootstrap()

export const CHECK = `set -u
a=$(systemctl is-active havn 2>/dev/null || true)
w=$(systemctl show -p WorkingDirectory --value havn 2>/dev/null || true)
l=$(readlink /home/havn/havn 2>/dev/null || true)
echo "havn: $a"
if [ "$w" = /opt/havn ]; then echo "havn.service: runs from /opt/havn"; else echo "havn.service: NOT running from /opt/havn"; fi
if [ "$l" = /opt/havn ]; then echo "/home/havn/havn: links to /opt/havn"; else echo "/home/havn/havn: NOT a link to /opt/havn"; fi
[ "$a" = active ] && [ "$w" = /opt/havn ] && [ "$l" = /opt/havn ] && echo MOVE_OK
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
export function moveToOpt(
  host: string,
  ssh: Ssh = realSsh,
  io: Io = { log: console.log, warn: console.error, write: (s) => process.stdout.write(s) },
  opts: MoveOptions = {},
): number {
  const asRoot = (script: string) => {
    const r = ssh('havn-admin', host, 'sudo -n bash -s', script)
    io.write(r.out)
    return r
  }
  /** The box refuses an undo past its two-hour window; then nothing is changed and the operator is told. */
  const undo = (why: string, already: boolean): number => {
    io.warn(`${why} Putting the old install back.`)
    const u = ssh('havn-admin', host, UNDO)
    io.write(u.out)
    if (u.code === SSH_LOST) io.warn(`Connection lost while putting it back. ssh havn-admin@${host} and run: sudo ${WRAPPER} --undo`)
    else if (u.ok) io.warn(`Put back: ${host} runs the old install again.`)
    else if (already) io.warn(`${host} was not put back (see the lines above: a move more than two hours old is not undone, since that would lose what the assistant did since). It still runs from /opt/havn. Fix it there: npm run enable-egress -- ${host}, restart havn, then npm run enable-egress -- ${host} --prove.`)
    else io.warn(`Putting it back did not finish. ssh havn-admin@${host} and run: sudo ${WRAPPER} --undo`)
    return 1
  }

  io.log(`== 1. check havn-admin on ${host}`)
  const s = ssh('havn-admin', host, 'sudo -n true')
  if (!s.ok) {
    io.warn(s.code === SSH_LOST ? `Cannot reach ${host} over ssh. Nothing was changed.` : `havn-admin cannot sudo on ${host}. Run npm run split-admin -- ${host} first. Nothing was changed.`)
    return 1
  }

  const lk = asRoot(LOCK_CHECK)
  if (lk.code === SSH_LOST) { io.warn(`Connection lost during the check. Nothing was changed. Run move-to-opt again.`); return 1 }
  if (!lk.out.includes('CHECK_OK')) {
    io.warn(`${host} is not locked yet (see the lines above). Run npm run lock-box -- ${host} first. Nothing was changed.`)
    return 1
  }

  io.log('== 2. egress holds before the move')
  const p0 = asRoot(PROVE)
  if (p0.code === SSH_LOST) { io.warn(`Connection lost during the check. Nothing was changed. Run move-to-opt again.`); return 1 }
  if (!p0.ok) {
    io.warn(`Egress does not hold on ${host} yet, so a check after the move would prove nothing. Run npm run enable-egress -- ${host}, restart havn, and npm run enable-egress -- ${host} --prove first. Nothing was changed.`)
    return 1
  }

  io.log('== 3. move to /opt/havn (builds the latest release first; this takes a few minutes)')
  const m = asRoot(bootstrap(opts))
  if (m.code === SSH_LOST) { io.warn(LOST); return 1 }
  if (!m.ok) {
    if (m.code === EXIT_BUSY) {
      io.warn(BUSY)
      return EXIT_BUSY
    }
    if (m.code === EXIT_NOT_READY) {
      io.warn('The latest release is not ready yet. Nothing was changed. Try again in a few minutes.')
      return EXIT_NOT_READY
    }
    io.warn(`The move did not finish on ${host}; see the lines above for what was put back.`)
    return 1
  }
  // A rerun after a dropped connection lands here too: the box is proven all the same.
  const already = m.out.split('\n').includes('Already moved.')

  io.log('== 4. egress holds after the move')
  const p = asRoot(PROVE)
  if (p.code === SSH_LOST) { io.warn(LOST); return 1 }
  if (!p.ok) return undo(`Egress does not hold on ${host} after the move.`, already)

  io.log('== 5. verify')
  const c = asRoot(CHECK)
  if (c.code === SSH_LOST) { io.warn(LOST); return 1 }
  if (!c.out.includes('MOVE_OK')) return undo(`The moved box on ${host} did not pass the final check.`, already)
  io.log(`Done. ${host} runs from /opt/havn. Logs: ssh havn-admin@${host} journalctl -u havn`)
  return 0
}

export function main(argv: string[]): void {
  const host = argv[0]
  const rest = argv.slice(1)
  if (!host || host.startsWith('-') || rest.some((a) => a !== '--keep-roles')) {
    console.error('Usage: npm run move-to-opt -- <ip-or-host> [--keep-roles]')
    process.exit(2)
  }
  process.exit(moveToOpt(host, realSsh, undefined, { keepRoles: rest.includes('--keep-roles') }))
}

if (process.argv[1]?.match(/move-to-opt\.(ts|js)$/)) main(process.argv.slice(2))

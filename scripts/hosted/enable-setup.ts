/**
 * Put the web setup page on a freshly provisioned hosted box and print the
 * one-time link to send the client (cards #211-#213). Replaces the SSH session
 * where the operator ran `npm run setup` for them.
 *
 * Run as root, once, after cloud-init has finished:
 *   sudo node /opt/havn/dist/scripts/hosted/enable-setup.js <hostname>   (as havn-admin)
 *
 * Card #308: it runs only from root-owned /opt/havn (assertRootOwnedTree and
 * the locked layout), so a box still on /home/havn/havn is refused. Root
 * never creates, chowns or removes anything under a havn-owned path: logs/
 * is made the way provision makes data folders (ownership set through the
 * fd), and an old setup marker in havn's store/ is removed by havn.
 *
 * What it does:
 *   - refuses if the box is already set up (/etc/havn/havn.env exists)
 *   - installs Caddy and writes an edge that exposes only /setup and the
 *     sign-in relay's hand-off, /connect/handoff (TLS from Let's Encrypt)
 *   - opens ufw 80/tcp (ACME) and 443/tcp
 *   - installs and starts havn-setup.service (as havn, no sudo), which serves
 *     the page until the client finishes and then writes store/setup-finished
 *   - arms havn-setup-done.path (root), which on that marker retires the
 *     setup units and enables and starts havn.service
 *   - issues the link (48 hours, single use) and prints it
 *
 * To reissue an expired link later (as havn):
 *   node dist/scripts/setup-web.js --issue-link <hostname>
 *
 * Later, enable-teams rewrites the same Caddyfile for Teams, voice and
 * shortcuts; /setup is gone from it then, and it 404s at the app anyway.
 */
import { execFileSync } from 'node:child_process'
import { closeSync, constants as FS, existsSync, fchmodSync, fchownSync, lstatSync, mkdirSync, openSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { ACCESS_LOG_PATH, buildCaddyfile, isValidHostname } from '../../src/deploy/teams-edge.js'
import { PROJECT_ROOT } from '../../src/env.js'
import { HAVN_ENV_FILE, LOCKED_ROOT, onLockedLayout } from '../../src/hosted/layout.js'
import {
  buildHandoffPath,
  buildHandoffService,
  buildSetupUnit,
  HANDOFF_PATH_UNIT,
  HANDOFF_SERVICE_UNIT,
  SETUP_FINISHED_MARKER,
  SETUP_UNIT_NAME,
  SETUP_UNIT_PATH,
} from '../../src/deploy/setup-edge.js'
import { assertRootOwnedTree, type TreeStat } from './egress-helper.js'

const ENV = { ...process.env, DEBIAN_FRONTEND: 'noninteractive', NEEDRESTART_MODE: 'a' }

/** Everything enable-setup does to the box, so a test can see each step. */
export interface SetupDeps {
  uid: () => number | undefined
  /** This script's own install (PROJECT_ROOT). */
  root: string
  /** onLockedLayout() for that install. */
  locked: boolean
  treeStat?: TreeStat
  run: (cmd: string, args: string[]) => void
  output: (cmd: string, args: string[], cwd: string) => string
  installed: (cmd: string) => boolean
  exists: (p: string) => boolean
  mkdirp: (p: string) => void
  write: (p: string, content: string) => void
  /** A havn-owned data folder inside root-owned /opt/havn, made like provision makes them. */
  havnDataDir: (p: string) => void
  caddyVersion: () => string | undefined
  log: (m: string) => void
  error: (m: string) => void
}

/** uid and gid of havn, from id(1). */
function havnIds(): { uid: number; gid: number } {
  const id = (flag: string) => Number(execFileSync('id', [flag, 'havn'], { encoding: 'utf-8' }).trim())
  return { uid: id('-u'), gid: id('-g') }
}

/**
 * A data folder in root-owned /opt/havn: an existing real folder is left as
 * it is; a missing one is made 0700, then given to havn and set 0750 through
 * its fd (O_NOFOLLOW), the way provision makes data folders. Its parent is
 * root's, so the name cannot be swapped under us. Anything else is refused.
 */
export function makeHavnDataDir(p: string): void {
  try {
    const st = lstatSync(p)
    if (st.isDirectory() && !st.isSymbolicLink()) return
    throw new Error(`${p} is not a folder; not touching it`)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  mkdirSync(p, { mode: 0o700 })
  const fd = openSync(p, FS.O_RDONLY | FS.O_DIRECTORY | FS.O_NOFOLLOW)
  try {
    const havn = havnIds()
    fchownSync(fd, havn.uid, havn.gid)
    fchmodSync(fd, 0o750)
  } finally {
    closeSync(fd)
  }
}

export function realSetupDeps(): SetupDeps {
  return {
    uid: () => process.getuid?.(),
    root: PROJECT_ROOT,
    locked: onLockedLayout(),
    run: (cmd, args) => { execFileSync(cmd, args, { stdio: 'inherit', env: ENV }) },
    output: (cmd, args, cwd) => execFileSync(cmd, args, { encoding: 'utf-8', cwd }),
    installed: (cmd) => {
      try {
        execFileSync('which', [cmd], { stdio: 'ignore' })
        return true
      } catch {
        return false
      }
    },
    exists: (p) => existsSync(p),
    mkdirp: (p) => { mkdirSync(p, { recursive: true }) },
    write: (p, content) => { writeFileSync(p, content) },
    havnDataDir: makeHavnDataDir,
    caddyVersion: () => {
      try {
        return execFileSync('caddy', ['version'], { encoding: 'utf-8', env: ENV }).trim()
      } catch {
        return undefined
      }
    },
    log: (m) => console.log(m),
    error: (m) => console.error(m),
  }
}

/** The whole run. Returns the exit code. */
export function enableSetup(argv: string[], d: SetupDeps = realSetupDeps()): number {
  const hostname = argv[0] ?? ''
  if (d.uid() !== 0) {
    d.error('Run as root: sudo, from the havn-admin login.')
    return 1
  }
  if (!isValidHostname(hostname)) {
    d.error(`Usage: sudo node ${LOCKED_ROOT}/dist/scripts/hosted/enable-setup.js <hostname>   (e.g. 5-161-197-79.sslip.io)`)
    return 1
  }
  try {
    assertRootOwnedTree(d.root, d.treeStat, d.uid)
  } catch (err) {
    d.error((err as Error).message)
    return 1
  }
  // A root-owned tree anywhere else would still have root write into havn's
  // /home/havn/havn, so only the locked layout is supported.
  if (!d.locked) {
    d.error(`Run this from ${LOCKED_ROOT}: sudo node ${LOCKED_ROOT}/dist/scripts/hosted/enable-setup.js <hostname>`)
    return 1
  }
  const installDir = LOCKED_ROOT
  if (d.exists(HAVN_ENV_FILE)) {
    d.error(`This box is already set up (${HAVN_ENV_FILE} exists). Web setup is only for a new box.`)
    return 1
  }

  if (!d.installed('caddy')) {
    d.run('apt-get', ['update', '-q'])
    d.run('apt-get', ['install', '-y', 'caddy'])
  }
  d.mkdirp(dirname(ACCESS_LOG_PATH))
  try {
    d.run('chown', ['caddy:caddy', dirname(ACCESS_LOG_PATH)])
  } catch {
    // No caddy user (unusual install); Caddy will report the real problem.
  }
  d.write(
    '/etc/caddy/Caddyfile',
    // connect: the relay hand-off, so /connect works once setup hands over (card #216).
    buildCaddyfile(hostname, { teams: false, shortcuts: false, voice: false, connect: true, setup: true, caddyVersion: d.caddyVersion() })
  )
  d.run('caddy', ['validate', '--config', '/etc/caddy/Caddyfile', '--adapter', 'caddyfile'])
  d.run('ufw', ['allow', '80/tcp'])
  d.run('ufw', ['allow', '443/tcp'])
  d.run('systemctl', ['enable', '--now', 'caddy'])
  try {
    d.run('systemctl', ['reload', 'caddy'])
  } catch {
    d.run('systemctl', ['restart', 'caddy'])
  }

  d.havnDataDir(`${installDir}/logs`)
  d.write(SETUP_UNIT_PATH, buildSetupUnit(installDir))
  d.write(`/etc/systemd/system/${HANDOFF_PATH_UNIT}`, buildHandoffPath(installDir))
  d.write(`/etc/systemd/system/${HANDOFF_SERVICE_UNIT}`, buildHandoffService(installDir, d.locked))
  d.run('systemctl', ['daemon-reload'])
  // A marker left from an earlier attempt would fire the handoff at once.
  // store/ is havn's, so havn removes it.
  d.run('runuser', ['-u', 'havn', '--', 'rm', '-f', '--', `${installDir}/${SETUP_FINISHED_MARKER}`])
  // Armed before the setup page goes up, so a finish can never be missed.
  d.run('systemctl', ['enable', '--now', HANDOFF_PATH_UNIT])

  // Issued as havn, so the link file belongs to the user the setup server runs as.
  const out = d.output('runuser', ['-u', 'havn', '--', '/usr/bin/node', '--import', `${installDir}/dist/src/hosted/node-paths.js`, `${installDir}/dist/scripts/setup-web.js`, '--issue-link', hostname], installDir)
  d.run('systemctl', ['enable', '--now', SETUP_UNIT_NAME])

  d.log('\nWeb setup is live. Send the client this link:\n')
  d.log(`  ${out.trim().split('\n')[0]}\n`)
  d.log('It works once and expires in 48 hours. Caddy gets its certificate on the first visit; give it a minute.')
  d.log(`Reissue later (as havn): node --import ${installDir}/dist/src/hosted/node-paths.js ${installDir}/dist/scripts/setup-web.js --issue-link ${hostname}`)
  return 0
}

if (process.argv[1]?.match(/enable-setup\.(ts|js)$/)) process.exit(enableSetup(process.argv.slice(2)))

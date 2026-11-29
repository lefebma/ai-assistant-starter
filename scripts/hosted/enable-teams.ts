/**
 * Expose the Teams webhook (and optionally the voice UI) on a hosted Havn box.
 *
 * Run as root from the havn-admin login (the havn user has no general sudo),
 * once, after cloud-init has finished and the app is built:
 *   sudo node /opt/havn/dist/scripts/hosted/enable-teams.js <hostname>
 *   sudo node /opt/havn/dist/scripts/hosted/enable-teams.js <hostname> --voice
 *   sudo node /opt/havn/dist/scripts/hosted/enable-teams.js <hostname> --web
 *
 * Card #308: it runs only from root-owned /opt/havn (assertRootOwnedTree and
 * the locked layout), so a box still on /home/havn/havn is refused until it
 * moves. Its settings go into /etc/havn/havn.env through the root tool
 * (`havn-root.mjs env-set`, the same allowlist and value checks as every
 * other write there); root never reads or writes a havn-owned .env.
 *
 * --voice exposes the voice UI and records PUBLIC_HOSTNAME in havn.env so the
 * assistant can build links for it. The page is not gated by a shared secret in
 * this config: each user mints their own expiring link with `/voice ui` in
 * chat, and the app validates it (src/voice-links.ts).
 *
 * What it does:
 *   - installs Caddy (Ubuntu 24.04 universe) for automatic Let's Encrypt TLS
 *   - proxies https://<hostname>/api/teams/* to the app on 127.0.0.1:3030
 *   - with --voice: exposes /voice (token-gated), static assets, and API routes
 *   - opens ufw 80/tcp (ACME HTTP-01 challenge) and 443/tcp; 3030 stays closed
 *   - prints endpoints to configure
 *
 * sslip.io turns an IP into a resolvable name (1-2-3-4.sslip.io) so there is no
 * DNS to manage; an owned subdomain works the same way. Every command runs via
 * execFileSync with an argument array: no shell, nothing interpolated.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { ACCESS_LOG_PATH, buildCaddyfile, isValidHostname, newBearerTokenLine } from '../../src/deploy/teams-edge.js'
import { ROOT_TOOL } from '../../src/deploy/setup-edge.js'
import { PROJECT_ROOT } from '../../src/env.js'
import { HAVN_ENV_FILE, LOCKED_ROOT, onLockedLayout } from '../../src/hosted/layout.js'
import { assertRootOwnedTree, type TreeStat } from './egress-helper.js'

const USAGE = 'Usage: sudo node /opt/havn/dist/scripts/hosted/enable-teams.js <hostname> [--voice] [--web]   (e.g. 5-161-197-79.sslip.io)'
const ENV = { ...process.env, DEBIAN_FRONTEND: 'noninteractive', NEEDRESTART_MODE: 'a' }

/** Everything enable-teams does to the box, so a test can see each step. */
export interface TeamsDeps {
  uid: () => number | undefined
  /** This script's own install (PROJECT_ROOT). */
  root: string
  /** onLockedLayout() for that install. */
  locked: boolean
  treeStat?: TreeStat
  run: (cmd: string, args: string[]) => void
  installed: (cmd: string) => boolean
  caddyVersion: () => string | undefined
  mkdirp: (p: string) => void
  write: (p: string, content: string) => void
  readFile: (p: string) => string
  /** `havn-root.mjs env-set` with these KEY=value lines on stdin; true when it set them. */
  envSet: (lines: string[]) => boolean
  token: () => string
  log: (m: string) => void
  error: (m: string) => void
}

export function realTeamsDeps(): TeamsDeps {
  return {
    uid: () => process.getuid?.(),
    root: PROJECT_ROOT,
    locked: onLockedLayout(),
    run: (cmd, args) => { execFileSync(cmd, args, { stdio: 'inherit', env: ENV }) },
    installed: (cmd) => {
      try {
        execFileSync('which', [cmd], { stdio: 'ignore' })
        return true
      } catch {
        return false
      }
    },
    caddyVersion,
    mkdirp: (p) => { mkdirSync(p, { recursive: true }) },
    write: (p, content) => { writeFileSync(p, content) },
    readFile: (p) => readFileSync(p, 'utf-8'),
    // The values ride on stdin, never on a command line another user could read.
    envSet: (lines) => spawnSync('/usr/bin/node', [ROOT_TOOL, 'env-set'], {
      input: lines.map((l) => `${l}\n`).join(''),
      stdio: ['pipe', 'inherit', 'inherit'],
      env: { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin' },
    }).status === 0,
    token: () => randomBytes(32).toString('hex'),
    log: (m) => console.log(m),
    error: (m) => console.error(m),
  }
}

/** Root reads its own root-owned env file; it never writes it, the root tool does. */
function readEnv(d: TeamsDeps): string | null {
  try {
    return d.readFile(HAVN_ENV_FILE)
  } catch {
    d.error(`Cannot read ${HAVN_ENV_FILE}; is this box set up yet?`)
    return null
  }
}

/**
 * Record the edge hostname so `/voice ui` can build links. env-set replaces
 * the value in place if the key already exists (re-running with a new
 * hostname should move the links, not leave two lines fighting).
 */
function writePublicHostname(hostname: string, d: TeamsDeps): boolean {
  if (d.envSet([`PUBLIC_HOSTNAME=${hostname}`])) return true
  d.error(`Could not set PUBLIC_HOSTNAME in ${HAVN_ENV_FILE}; see the line above.`)
  return false
}

/**
 * Give the box an HTTP API credential before anything is exposed. Without one
 * the app would have refused operator calls from the edge anyway (1.26.3), but
 * an edge should never go up on a box whose API has no key at all. Never
 * printed: the operator reads it from the env file if they need it.
 */
function ensureBoxToken(d: TeamsDeps): boolean {
  const content = readEnv(d)
  if (content === null) return false
  const line = newBearerTokenLine(content, d.token)
  if (line === null) return true
  if (!d.envSet([line])) {
    d.error(`Could not set the box API token in ${HAVN_ENV_FILE}; see the line above.`)
    return false
  }
  d.log(`  Generated the box API token in ${HAVN_ENV_FILE} (it had none). Restart the service to apply it.`)
  return true
}

/**
 * The installed Caddy's version, or undefined if it will not say.
 *
 * It decides how request buffering is spelled (see bufferStyleFor), and getting
 * it wrong is caught by the `caddy validate` run below rather than shipping a
 * broken edge, so a wrong guess costs a clear error and not an outage.
 */
function caddyVersion(): string | undefined {
  try {
    return execFileSync('caddy', ['version'], { encoding: 'utf-8', env: ENV }).trim()
  } catch {
    return undefined
  }
}

const RESTART_OVERRIDE_DIR = '/etc/systemd/system/havn.service.d'
const RESTART_OVERRIDE_PATH = `${RESTART_OVERRIDE_DIR}/restart-delay.conf`

/**
 * A Teams box does not poll, so the unit's 70-second restart delay buys it
 * nothing and costs it messages. Teams pushes each message once; while the app
 * is down the edge has no upstream, and a message sent in that window is gone
 * rather than late. The 70 seconds exists for Telegram, where a poller starting
 * inside Telegram's ~60s getUpdates conflict window gets a 409, so drop it here
 * rather than in the unit template every platform shares.
 *
 * Five seconds puts a restart inside the window Caddy will hold a webhook for
 * (see lb_try_duration in the Caddyfile), which is what turns a lost message
 * into a slow one.
 */
function writeRestartOverride(d: TeamsDeps): void {
  d.mkdirp(RESTART_OVERRIDE_DIR)
  d.write(
    RESTART_OVERRIDE_PATH,
    [
      '# Written by enable-teams. A webhook box has no poller to collide with,',
      "# so it does not need the unit's Telegram-shaped restart delay.",
      '[Service]',
      'RestartSec=5',
      '',
    ].join('\n')
  )
  d.run('systemctl', ['daemon-reload'])
  d.log(`  Restart delay lowered to 5s (${RESTART_OVERRIDE_PATH}).`)
}

/** The whole run. Returns the exit code. */
export function enableTeams(args: string[], d: TeamsDeps = realTeamsDeps()): number {
  const hostname = args.find(a => !a.startsWith('--'))
  const enableVoice = args.includes('--voice')
  const enableWeb = args.includes('--web')

  if (!hostname) {
    d.error(USAGE)
    return 1
  }
  if (d.uid() !== 0) {
    d.error('Run as root: sudo, from the havn-admin login.')
    return 1
  }
  if (!isValidHostname(hostname)) {
    d.error(`Not a valid hostname: ${hostname}`)
    return 1
  }
  try {
    assertRootOwnedTree(d.root, d.treeStat, d.uid)
  } catch (err) {
    d.error((err as Error).message)
    return 1
  }
  // A root-owned tree anywhere else would still leave the settings in havn's
  // /home/havn/havn/.env, so only the locked layout is supported.
  if (!d.locked) {
    d.error(`Run this from ${LOCKED_ROOT}: sudo node ${LOCKED_ROOT}/dist/scripts/hosted/enable-teams.js <hostname>`)
    return 1
  }

  if (!d.installed('caddy')) {
    d.run('apt-get', ['update', '-q'])
    d.run('apt-get', ['install', '-y', 'caddy'])
  }

  // Before the edge exists, not after: there must be no window where the API is
  // reachable without a credential.
  if (!ensureBoxToken(d)) return 1
  if ((enableVoice || enableWeb) && !writePublicHostname(hostname, d)) return 1

  // The apt package creates this, but a box where Caddy was installed another
  // way would otherwise fail to start on a log path it cannot write.
  d.mkdirp(dirname(ACCESS_LOG_PATH))
  try {
    d.run('chown', ['caddy:caddy', dirname(ACCESS_LOG_PATH)])
  } catch {
    // No caddy user (unusual install); Caddy will report the real problem.
  }

  d.write(
    '/etc/caddy/Caddyfile',
    buildCaddyfile(hostname, { teams: true, voice: enableVoice, web: enableWeb, caddyVersion: d.caddyVersion() })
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

  writeRestartOverride(d)

  d.log(`Edge configured. Restart the service so it picks up any ${HAVN_ENV_FILE} changes: sudo systemctl restart havn`)
  d.log(`  Teams endpoint: https://${hostname}/api/teams/messages`)
  if (enableVoice) {
    d.log(`  Voice UI:       https://${hostname}/voice`)
    d.log('                  Users get their own link by sending /voice ui in chat.')
    d.log('                  Restart the service so it picks up PUBLIC_HOSTNAME:')
    d.log('                    sudo systemctl restart havn')
  }
  if (enableWeb) {
    d.log(`  Web app:        https://${hostname}/app`)
    d.log('                  Users get a sign-in link by sending /app in chat.')
    d.log('                  Restart the service so it picks up PUBLIC_HOSTNAME:')
    d.log('                    sudo systemctl restart havn')
  }
  d.log('  Caddy obtains the certificate on first request; give it a minute.')
  d.log(`  Check: curl -si https://${hostname}/api/teams/messages -X POST | head -1`)
  return 0
}

if (process.argv[1]?.match(/enable-teams\.(ts|js)$/)) process.exit(enableTeams(process.argv.slice(2)))

/**
 * Manage hosted boxes' access to the maps proxy (card #266). Run from your own
 * machine with the Worker's address and your admin token in the environment:
 *
 *   HAVN_MAPS_URL=https://havn-maps.<you>.workers.dev HAVN_MAPS_ADMIN_TOKEN=... \
 *   npm run maps-token -- issue <box-name> <ip-or-host>   # new token, written to the box
 *   npm run maps-token -- revoke <box-name>               # that box only
 *   npm run maps-token -- quota <box-name> <requests>     # monthly requests for that box
 *   npm run maps-token -- usage [YYYY-MM]                 # requests and cost per box
 *
 * issue replaces any earlier token for the box, then stores the new one and
 * the proxy's URL in the box's vault (MAPS_PROXY_TOKEN, MAPS_PROXY_URL), as havn.
 * The token travels on stdin, never on a command line. On a box on the
 * locked layout (card #308) .env is root's /etc/havn/havn.env: an old
 * MAPS_PROXY_URL line there is updated through the root tool's env-set
 * instead of being edited as havn. `npm run provision`
 * does this for a new box when the same two variables are set. Maps calls
 * read both fresh, so no restart is needed.
 */
import { spawnSync } from 'node:child_process'
import { checkSetting, LAYOUT_PROBE, parseLayout, runAsHavn, SSH_OPTS } from './box-ssh.js'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { BOX_NAME } from '../../src/assurance/witness-protocol.js'
import { ROOT_TOOL } from '../../src/deploy/setup-edge.js'
import { HAVN_ENV_FILE } from '../../src/hosted/layout.js'

/**
 * Run as havn on the box: token and URL into the vault. It never creates
 * .env: provisioning runs this before web setup, and web setup refuses a box
 * that already has a .env (card #301). On a box set up before #301 a
 * MAPS_PROXY_URL line in .env is removed, so the vault copy is the only one;
 * everything else in .env is kept. The values ride inside the script as
 * base64 (bash -s reads the script from stdin, so a trailing data line would
 * be read as script).
 */
export function connectScript(url: string, token: string, installDir = '$HOME/havn', editEnv = true): string {
  const b64 = (v: string) => Buffer.from(v, 'utf-8').toString('base64')
  const env = editEnv
    ? `f="${installDir}/.env"
if [ -f "$f" ] && grep -qE '^MAPS_PROXY_URL=' "$f"; then
  tmp=$(mktemp)
  grep -vE '^MAPS_PROXY_URL=' "$f" > "$tmp" || true
  cat "$tmp" > "$f"
  rm -f "$tmp"
fi
`
    : ''
  return `set -euo pipefail
cd "${installDir}"
printf %s '${b64(token)}' | base64 -d | node dist/scripts/vault-cli.js set MAPS_PROXY_TOKEN
printf %s '${b64(url)}' | base64 -d | node dist/scripts/vault-cli.js set MAPS_PROXY_URL
${env}echo "maps proxy connected"
`
}

/**
 * Run as root on a box on the locked layout: havn.env is root's, so havn
 * cannot drop an old MAPS_PROXY_URL line from it. When one is there, it is
 * set to the same URL the vault now holds, through the root tool's env-set
 * (which has no removal), so the two agree. Nothing is added when there is
 * no such line, and nothing is created before setup.
 */
export function lockedEnvScript(url: string, tool: string = ROOT_TOOL, node = '/usr/bin/node', envFile: string = HAVN_ENV_FILE): string {
  const line = Buffer.from(`MAPS_PROXY_URL=${url}\n`, 'utf-8').toString('base64')
  return `set -euo pipefail
if [ -f ${envFile} ] && grep -qE '^MAPS_PROXY_URL=' ${envFile}; then
  printf %s '${line}' | base64 -d | ${node} ${tool} env-set
fi
`
}

export interface MapsAdmin {
  url: string
  adminToken: string
  fetch?: typeof fetch
}

async function admin(a: MapsAdmin, method: string, path: string, body?: unknown): Promise<unknown> {
  const res = await (a.fetch ?? fetch)(`${a.url.replace(/\/+$/, '')}${path}`, {
    method,
    headers: { authorization: `Bearer ${a.adminToken}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`The maps proxy refused (${res.status}): ${await res.text()}`)
  return res.json()
}

export async function issueToken(a: MapsAdmin, box: string): Promise<string> {
  if (!BOX_NAME.test(box)) throw new Error(`Bad box name "${box}": lowercase letters, digits and dashes.`)
  return ((await admin(a, 'POST', `/v1/admin/boxes/${box}/token`)) as { token: string }).token
}

export async function revokeToken(a: MapsAdmin, box: string): Promise<void> {
  if (!BOX_NAME.test(box)) throw new Error(`Bad box name "${box}": lowercase letters, digits and dashes.`)
  await admin(a, 'POST', `/v1/admin/boxes/${box}/revoke`)
}

export type RootRunner = (host: string, script: string) => Promise<{ code: number; out: string }>

/**
 * Ask the box its layout (root-owned state only), issue a token, write it to
 * the vault as havn, and on the locked layout bring havn.env in line through
 * env-set. Throws with a plain reason.
 */
export async function connectBox(
  a: MapsAdmin,
  box: string,
  host: string,
  runOnBox: (host: string, script: string) => Promise<{ code: number; stderr?: string }> = sshScript,
  rootOnBox: RootRunner = sshRootScript,
): Promise<void> {
  const url = a.url.replace(/\/+$/, '')
  checkSetting('HAVN_MAPS_URL', url, 'url')
  const probe = await rootOnBox(host, LAYOUT_PROBE)
  const layout = parseLayout(probe.code, probe.out)
  if (!layout) throw new Error(`Cannot ask ${host} where its settings live (ssh havn-admin@${host}, exit ${probe.code}). Nothing was changed.`)
  const token = await issueToken(a, box)
  try {
    checkSetting('The maps token', String(token ?? ''), 'token')
  } catch (err) {
    throw new Error(`${(err as Error).message}. The token is live but unused; re-run issue to replace it.`)
  }
  const r = await runOnBox(host, connectScript(url, token, '$HOME/havn', layout === 'old'))
  if (r.code !== 0) {
    throw new Error(`Writing the maps token on ${host} failed (exit ${r.code}). The new token is live but unused; re-run issue to replace it.`)
  }
  if (layout === 'locked') {
    const e = await rootOnBox(host, lockedEnvScript(url))
    if (e.code !== 0) throw new Error(`The token is in the vault on ${host}, but updating MAPS_PROXY_URL in ${HAVN_ENV_FILE} failed (exit ${e.code}). Re-run issue.`)
  }
}

/** Run `script` on the box as root, through havn-admin's sudo; stdout captured. */
export async function sshRootScript(host: string, script: string): Promise<{ code: number; out: string }> {
  const r = spawnSync('ssh', [...SSH_OPTS, `havn-admin@${host}`, 'sudo -n bash -s'], { input: script, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'inherit'] })
  return { code: r.status ?? 255, out: r.stdout ?? '' }
}

export async function sshScript(host: string, script: string): Promise<{ code: number; stderr?: string }> {
  const r = runAsHavn(host, script, { stdio: ['pipe', 'inherit', 'inherit'] })
  return { code: r.status ?? 255 }
}

/** The proxy's admin settings from the operator's environment, or null when unset. */
export function mapsAdminFromEnv(env: NodeJS.ProcessEnv = process.env): MapsAdmin | null {
  const url = (env.HAVN_MAPS_URL ?? '').trim()
  const adminToken = (env.HAVN_MAPS_ADMIN_TOKEN ?? '').trim()
  return url && adminToken ? { url, adminToken } : null
}

const USAGE = `Usage (with HAVN_MAPS_URL and HAVN_MAPS_ADMIN_TOKEN set):
  npm run maps-token -- issue <box-name> <ip-or-host>
  npm run maps-token -- revoke <box-name>
  npm run maps-token -- quota <box-name> <requests-per-month>
  npm run maps-token -- usage [YYYY-MM]`

export async function main(argv: string[]): Promise<void> {
  const a = mapsAdminFromEnv()
  const [cmd, ...rest] = argv
  if (!a || !cmd) {
    console.error(USAGE)
    process.exit(2)
  }
  try {
    if (cmd === 'issue' && rest.length === 2) {
      await connectBox(a, rest[0], rest[1])
      console.log(`Done. ${rest[1]} uses the maps proxy as ${rest[0]}; any earlier token for it no longer works.`)
    } else if (cmd === 'revoke' && rest.length === 1) {
      await revokeToken(a, rest[0])
      console.log(`Revoked. ${rest[0]} gets "travel time not available" until you issue it a new token.`)
    } else if (cmd === 'quota' && rest.length === 2) {
      const out = await admin(a, 'POST', `/v1/admin/boxes/${rest[0]}/quota`, { monthlyRequests: Number(rest[1]) })
      console.log(JSON.stringify(out))
    } else if (cmd === 'usage' && rest.length <= 1) {
      console.log(JSON.stringify(await admin(a, 'GET', `/v1/admin/usage${rest[0] ? `?month=${encodeURIComponent(rest[0])}` : ''}`), null, 2))
    } else {
      console.error(USAGE)
      process.exit(2)
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) void main(process.argv.slice(2))

/**
 * Connect a hosted box to the off-box audit witness (card #196, part 2). Run
 * from your own machine:
 *
 *   HAVN_WITNESS_URL=https://havn-audit.<you>.workers.dev \
 *   HAVN_WITNESS_ADMIN_TOKEN=... \
 *   npm run witness-token -- <box-name> <ip-or-host>
 *
 * Asks the witness for a new token for <box-name> (any earlier token for that
 * box stops working), then writes AUDIT_WITNESS_URL and AUDIT_WITNESS_TOKEN
 * into the box's settings. The token travels on stdin, never on a command
 * line. The assistant starts shipping at its next restart; this does not
 * restart it.
 *
 * Where they go depends on the box (card #308). One on the locked layout
 * (LAYOUT_PROBE, which reads only root-owned state) keeps its settings in
 * root-owned /etc/havn/havn.env, so the write goes through havn-admin's sudo
 * to the root tool's env-set, which applies the same allowlist and value
 * checks as every other write there. Any other box gets them in ~/havn/.env
 * as havn, as before.
 *
 * Box names are the witness's storage prefix: lowercase letters, digits and
 * dashes, e.g. havn-marina. Reusing a name continues that box's chain.
 */
import { spawnSync } from 'node:child_process'
import { checkSetting, LAYOUT_PROBE, parseLayout, runAsHavn, SSH_OPTS } from './box-ssh.js'
import { BOX_NAME } from '../../src/assurance/witness-protocol.js'
import { ROOT_TOOL } from '../../src/deploy/setup-edge.js'

/**
 * Run as root on a moved box: both lines to the root tool on stdin. The
 * values ride inside the script as base64, as below.
 */
export function movedEnvScript(url: string, token: string, tool: string = ROOT_TOOL, node = '/usr/bin/node'): string {
  const lines = Buffer.from(`AUDIT_WITNESS_URL=${url}\nAUDIT_WITNESS_TOKEN=${token}\n`, 'utf-8').toString('base64')
  return `set -euo pipefail
printf %s '${lines}' | base64 -d | ${node} ${tool} env-set
`
}

/**
 * Run as havn on the box: replace the two lines in .env, keep everything else.
 * The values ride inside the script as base64 (bash -s reads the script from
 * stdin, so a trailing data line would be read as script, not by `read`).
 */
export function writeEnvScript(url: string, token: string): string {
  const b64 = (v: string) => Buffer.from(v, 'utf-8').toString('base64')
  return `set -euo pipefail
url=$(printf %s '${b64(url)}' | base64 -d)
token=$(printf %s '${b64(token)}' | base64 -d)
f="$HOME/havn/.env"
touch "$f"
tmp=$(mktemp)
grep -vE '^(AUDIT_WITNESS_URL|AUDIT_WITNESS_TOKEN)=' "$f" > "$tmp" || true
printf 'AUDIT_WITNESS_URL=%s\\nAUDIT_WITNESS_TOKEN=%s\\n' "$url" "$token" >> "$tmp"
cat "$tmp" > "$f"
rm -f "$tmp"
chmod 600 "$f"
echo "written to $f"
`
}

export interface WitnessDeps {
  fetch: typeof fetch
  ssh: (user: string, host: string, command: string, stdin?: string) => { code: number; out: string }
  runAsHavn: (host: string, script: string) => { code: number }
  log: (m: string) => void
  error: (m: string) => void
}

export const realWitnessDeps = (): WitnessDeps => ({
  fetch: (input, init) => fetch(input, init),
  ssh: (user, host, command, stdin) => {
    const r = spawnSync('ssh', [...SSH_OPTS, `${user}@${host}`, command], { input: stdin, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'inherit'] })
    return { code: r.status ?? 255, out: r.stdout ?? '' }
  },
  runAsHavn: (host, script) => ({ code: runAsHavn(host, script, { stdio: ['pipe', 'inherit', 'inherit'] }).status ?? 255 }),
  log: (m) => console.log(m),
  error: (m) => console.error(m),
})

/** The whole run. Returns the exit code. */
export async function witnessToken(argv: string[], env: Record<string, string | undefined> = process.env, d: WitnessDeps = realWitnessDeps()): Promise<number> {
  const [box, host] = argv
  const url = (env.HAVN_WITNESS_URL ?? '').replace(/\/+$/, '')
  const admin = env.HAVN_WITNESS_ADMIN_TOKEN ?? ''
  if (!box || !host || !url || !admin) {
    d.error('Usage: HAVN_WITNESS_URL=... HAVN_WITNESS_ADMIN_TOKEN=... npm run witness-token -- <box-name> <ip-or-host>')
    return 2
  }
  if (!BOX_NAME.test(box)) {
    d.error(`Bad box name "${box}": lowercase letters, digits and dashes.`)
    return 2
  }
  try {
    checkSetting('HAVN_WITNESS_URL', url, 'url')
  } catch (err) {
    d.error((err as Error).message)
    return 2
  }
  // Asked before a token is issued: a box we cannot reach keeps its current one.
  const probe = d.ssh('havn-admin', host, 'sudo -n bash -s', LAYOUT_PROBE)
  const layout = parseLayout(probe.code, probe.out)
  if (!layout) {
    d.error(`Cannot ask ${host} where its settings live (ssh havn-admin@${host}, exit ${probe.code}). Nothing was changed.`)
    return 1
  }
  const moved = layout === 'locked'
  const res = await d.fetch(`${url}/v1/admin/boxes/${box}/token`, { method: 'POST', headers: { authorization: `Bearer ${admin}` } })
  if (!res.ok) {
    d.error(`The witness refused (${res.status}): ${await res.text()}`)
    return 1
  }
  const { token } = (await res.json()) as { token: string }
  try {
    checkSetting('The witness token', String(token ?? ''), 'token')
  } catch (err) {
    d.error(`${(err as Error).message}. The token is live but unused; re-run to issue another.`)
    return 1
  }
  d.log(`== token issued for ${box}`)
  let r: { code: number }
  if (moved) {
    const w = d.ssh('havn-admin', host, 'sudo -n bash -s', movedEnvScript(url, token))
    if (w.out) d.log(w.out.trimEnd())
    r = w
  } else {
    r = d.runAsHavn(host, writeEnvScript(url, token))
  }
  if (r.code !== 0) {
    d.error(`Writing ${moved ? '/etc/havn/havn.env' : '.env'} on ${host} failed. The new token is live but unused; re-run to issue another.`)
    return 1
  }
  d.log(`Done. ${host} ships to the witness as ${box} after its next restart (ssh havn-admin@<box> sudo systemctl restart havn).`)
  return 0
}

if (process.argv[1]?.match(/witness-token\.(ts|js)$/)) void witnessToken(process.argv.slice(2)).then((code) => process.exit(code))

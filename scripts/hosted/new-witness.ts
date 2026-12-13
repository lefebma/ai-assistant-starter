/** New boxes only. The admin credential stays on the operator's machine.
 * The box credential is sent over stdin and is never embedded in user-data.
 * Rechecking an interrupted installation cannot issue another token. */
import { spawnSync } from 'node:child_process'
import { isIPv4 } from 'node:net'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BOX_NAME, GENESIS_HASH, type BoxStatus } from '../../src/assurance/witness-protocol.js'
import { checkSetting, SSH_OPTS } from './box-ssh.js'

type State = BoxStatus & { problems: string[] }
type Step = 'probe' | 'stage' | 'verify' | 'seal'
type Remote = (host: string, box: string, step: Step, input?: string) => boolean

export function bootstrapCommand(box: string, step: Step) {
  if (!BOX_NAME.test(box) || !['probe', 'stage', 'verify', 'seal'].includes(step)) throw new Error('Invalid bootstrap request.')
  return 'sudo -n /usr/local/lib/havn/witness-bootstrap ' + step + ' ' + box
}

const ssh: Remote = (host, box, step, input) => {
  const r = spawnSync(
    '/usr/bin/ssh',
    [
      ...SSH_OPTS,
      '-T',
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      'ForwardAgent=no',
      'havn-admin@' + host,
      bootstrapCommand(box, step),
    ],
    { input: input ?? '', timeout: 85000, env: { HOME: process.env.HOME, PATH: '/usr/bin:/bin', SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK }, stdio: ['pipe', 'ignore', 'ignore'] }
  )
  return r.status === 0
}

export function requiredWitness(env = process.env, request = fetch, remote: Remote = ssh) {
  const url = (env.HAVN_WITNESS_URL ?? '').trim().replace(/\/+$/, '')
  const admin = env.HAVN_WITNESS_ADMIN_TOKEN?.trim()
  async function api(path: string, method: 'POST' | 'GET' = 'GET') {
    if (!url || !admin) throw new Error('Set HAVN_WITNESS_URL and HAVN_WITNESS_ADMIN_TOKEN before provisioning.')
    checkSetting('HAVN_WITNESS_URL', url, 'url')
    try {
      const response = await request(url + '/v1/admin/' + path, {
        method,
        headers: { authorization: 'Bearer ' + admin },
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      })
      if (response.ok) return await response.json()
    } catch {
      /* No network or response detail can enter CLI output. */
    }
    throw new Error('Witness request failed. Check the registry before retrying.')
  }
  async function status(box: string): Promise<State | undefined> {
    if (!BOX_NAME.test(box)) throw new Error('Invalid witness box name.')
    const body = await api('status')
    if (!Array.isArray(body?.boxes) || !body.boxes.every((s: State) => typeof s?.box === 'string'))
      throw new Error('Unexpected witness response.')
    const matches = body.boxes.filter((s: State) => s.box === box)
    if (matches.length > 1) throw new Error('Duplicate witness registration.')
    return matches[0]
  }
  async function preflight(box: string) {
    if (await status(box)) throw new Error('Box name already registered with the witness. No token was replaced.')
  }
  function step(host: string, box: string, name: Step, input?: string) {
    if (!isIPv4(host) || !BOX_NAME.test(box) || !remote(host, box, name, input))
      throw new Error('Witness ' + name + ' failed. Withhold setup and inspect the named box before retrying.')
  }
  async function verify(box: string, host: string) {
    const registered = await status(box)
    if (!registered || registered.head?.seq !== 0 || registered.head.hash !== GENESIS_HASH)
      throw new Error('New box requires a registered, empty witness chain.')
    step(host, box, 'verify')
    const s = await status(box)
    const recent = (at?: string | null) => !!at && Math.abs(Date.now() - Date.parse(at)) < 300000
    if (
      !s ||
      s.head?.seq !== 0 ||
      s.head.hash !== GENESIS_HASH ||
      s.conflicts !== 0 ||
      s.lastCheck?.ok !== true ||
      s.lastCheck.problems?.length !== 0 ||
      !recent(s.lastCheck.at) ||
      s.lastFullCheckAt === registered.lastFullCheckAt ||
      !recent(s.lastFullCheckAt) ||
      s.problems?.length !== 0
    )
      throw new Error('The witness has not confirmed a clean, recent full check. Do not hand off this box.')
    step(host, box, 'seal')
  }
  async function enroll(box: string, host: string) {
    step(host, box, 'probe')
    // Repeat the read after the several-minute boot wait.
    await preflight(box)
    const token = (await api('boxes/' + box + '/token', 'POST'))?.token
    if (
      typeof token !== 'string' ||
      !token.startsWith(box + '.') ||
      !/^[a-f0-9]{64}$/.test(token.slice(box.length + 1))
    )
      throw new Error('Unexpected witness credential. Inspect the registration before continuing.')
    step(host, box, 'stage', 'AUDIT_WITNESS_URL=' + url + '\nAUDIT_WITNESS_TOKEN=' + token + '\n')
    await verify(box, host)
  }
  return { preflight, enroll, verify }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [mode, box, host] = process.argv.slice(2)
  if (!['enroll', 'verify'].includes(mode) || !box || !host) {
    console.error('Usage: npx tsx scripts/hosted/new-witness.ts enroll|verify <box-name> <IPv4>')
    process.exitCode = 2
  } else {
    const witness = requiredWitness()
    void (mode === 'enroll' ? witness.enroll(box, host) : witness.verify(box, host))
      .then(() => console.log('Witness enrollment and full check verified for ' + box + '.'))
      .catch((err) => {
        console.error(err.message)
        process.exitCode = 1
      })
  }
}

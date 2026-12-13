import { LAYOUT_PROBE } from '../scripts/hosted/box-ssh.js'
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  addressFor,
  clientEmail,
  extractSetupLink,
  hostNameFor,
  provision,
  validateProvisionSpec,
  type ProvisionDeps,
  type ProvisionSpec,
  type SshResult,
} from '../src/deploy/provision.js'
import { parseProvisionArgs } from '../scripts/hosted/provision.js'
import { connectBox } from '../scripts/hosted/maps-token.js'
import { connectRelayBox } from '../scripts/hosted/relay-box.js'
import { CAN_RUN_BOX_SCRIPTS, fakeBox } from './box-script-fixture.js'

const ROOT = resolve(__dirname, '..')
const templates = {
  cloudInit: readFileSync(resolve(ROOT, 'deploy/cloud-init.yaml.template'), 'utf-8'),
  unit: readFileSync(resolve(ROOT, 'deploy/havn.service.template'), 'utf-8'),
}
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl marc@mini'
const TOKEN = 'A'.repeat(43)

const spec = (over: Partial<ProvisionSpec> = {}): ProvisionSpec => ({
  client: 'leif',
  country: 'us',
  timezone: 'America/New_York',
  sshPublicKey: KEY,
  ...over,
})

interface Call {
  method: string
  url: string
  body?: any
}

/** A Vultr + Cloudflare + box that behaves, with knobs for the failure cases. */
function world(opts: {
  spoof?: boolean
  existingInstance?: boolean
  existingDns?: boolean
  bootStatus?: 'done' | 'error'
  notProvisioned?: boolean
  enableOutput?: string
  enableCode?: number
} = {}) {
  const calls: Call[] = []
  const sshCalls: string[] = []
  const sshUsers: string[] = []
  let polls = 0
  let clock = 0
  let sshTries = 0

  const fetchFn = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ method, url, body })
    const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status })
    if (url.startsWith('https://api.vultr.com/v2/instances?label=')) {
      return json(200, { instances: opts.existingInstance ? [{ id: 'old', main_ip: '1.2.3.4' }] : [] })
    }
    if (url === 'https://api.vultr.com/v2/instances' && method === 'POST') {
      return json(202, { instance: { id: 'inst-1', status: 'pending', main_ip: '0.0.0.0' } })
    }
    if (url === 'https://api.vultr.com/v2/instances/inst-1') {
      polls++
      return json(200, { instance: polls < 3 ? { status: 'pending', main_ip: '0.0.0.0' } : { status: 'active', main_ip: '45.77.1.2' } })
    }
    if (url.endsWith('/backup-schedule')) return new Response(null, { status: 204 })
    if (url.includes('/dns_records?name=')) return json(200, { success: true, result: opts.existingDns ? [{ id: 'x' }] : [] })
    if (url.endsWith('/dns_records') && method === 'POST') return json(200, { success: true, result: { id: 'rec' } })
    return json(404, { error: 'unexpected ' + url })
  }) as unknown as typeof fetch

  const ssh = async (host: string, command: string, user?: string): Promise<SshResult> => {
    sshCalls.push(`${host} ${command}`)
    sshUsers.push(user ?? 'havn')
    if (command.startsWith('cloud-init status')) {
      sshTries++
      if (sshTries === 1) return { code: 255, stdout: '', stderr: 'Connection refused' }
      if (sshTries === 2) return { code: 0, stdout: 'status: running\n', stderr: '' }
      const status = opts.bootStatus ?? 'done'
      const create = calls.find(c => c.method === 'POST' && c.url.endsWith('/v2/instances'))!
      const data = Buffer.from(create.body.user_data, 'base64').toString('utf8')
      const proof = data.match(/content: '([a-f0-9]{64})'/)?.[1] ?? ''
      if (proof) expect(command).not.toContain(proof)
      return { code: status === 'error' ? 1 : 0, stdout: `status: ${status}\n${opts.notProvisioned ? '' : 'HAVN_READY\n' + (opts.spoof ? 'wrong' : proof)}`, stderr: '' }
    }
    if (command.includes('enable-setup.js')) {
      return {
        code: opts.enableCode ?? 0,
        stdout: opts.enableOutput ?? `Web setup is live. Send the client this link:\n\n  https://leif.gethavn.ai/setup?token=${TOKEN}\n`,
        stderr: '',
      }
    }
    return { code: 1, stdout: '', stderr: 'unexpected' }
  }

  const log: string[] = []
  const deps: ProvisionDeps = {
    witness: { preflight: async () => {}, enroll: async () => {} },
    fetch: fetchFn,
    vultrApiKey: 'vk',
    cloudflareToken: 'ct',
    cloudflareZoneId: 'zone1',
    ssh,
    sleep: async (ms) => {
      clock += ms
    },
    now: () => clock,
    log: (m) => log.push(m),
    templates,
  }
  return { deps, calls, sshCalls, sshUsers, log }
}

describe('naming and validation', () => {
  it('derives host and address from the client name', () => {
    expect(hostNameFor('leif')).toBe('havn-leif')
    expect(addressFor('leif')).toBe('leif.gethavn.ai')
  })

  it('refuses bad, reserved and unknown-country input', () => {
    expect(validateProvisionSpec(spec({ client: 'Leif B' }))[0]).toMatch(/lowercase/)
    expect(validateProvisionSpec(spec({ client: 'staging' }))[0]).toMatch(/reserved/)
    expect(validateProvisionSpec(spec({ client: 'www' }))[0]).toMatch(/reserved/)
    expect(validateProvisionSpec(spec({ country: 'uk' as never }))[0]).toMatch(/us or ca/)
    expect(validateProvisionSpec(spec({ client: 'smith-law' }))).toEqual([])
  })
})

describe('provision', () => {
  it('withholds all credentials when a host lacks the per-install cloud-init proof', async () => {
    const w = world({ spoof: true })
    let enrolled = false
    w.deps.witness.enroll = async () => { enrolled = true }
    await expect(provision(spec(), w.deps)).rejects.toThrow(/identity/)
    expect(enrolled).toBe(false)
    expect(w.sshCalls.some(c => c.includes('enable-setup.js'))).toBe(false)
  })

  it('requires a witness preflight before spending or changing DNS',async()=>{
    const w=world()
    w.deps.witness.preflight=async()=>{throw Error('witness refused')}
    await expect(provision(spec(),w.deps)).rejects.toThrow('witness refused')
    expect(w.calls.some(c=>c.method!=='GET')).toBe(false)
    expect(w.sshCalls).toEqual([])
  })
  it('blocks a setup link until witness verification passes and identifies the billable box',async()=>{
    const w=world()
    w.deps.witness.enroll=async(box,ip)=>{
      expect([box,ip]).toEqual(['havn-leif','45.77.1.2'])
      expect(w.sshCalls.some(c=>c.includes('HAVN_READY'))).toBe(true)
      throw Error('witness failed')
    }
    await expect(provision(spec(),w.deps)).rejects.toThrow(/witness failed[\s\S]+billing/)
    expect(w.sshCalls.some(c=>c.includes('enable-setup.js'))).toBe(false)
  })

  it('creates the box, backups, DNS, waits for boot, and returns the link', async () => {
    const w = world()
    const r = await provision(spec(), w.deps)
    expect(r).toEqual({
      instanceId: 'inst-1',
      hostName: 'havn-leif',
      ip: '45.77.1.2',
      region: 'ewr',
      address: 'leif.gethavn.ai',
      link: `https://leif.gethavn.ai/setup?token=${TOKEN}`,
    })

    const create = w.calls.find((c) => c.method === 'POST' && c.url.endsWith('/v2/instances'))!
    expect(create.body).toMatchObject({ region: 'ewr', plan: 'vc2-1c-2gb', os_id: 2284, label: 'havn-leif', backups: 'enabled' })
    const userData = Buffer.from(create.body.user_data, 'base64').toString('utf-8')
    expect(userData).toContain('hostname: havn-leif')
    expect(userData).toContain('PermitRootLogin no')
    expect(userData).toContain('usermod -L -e 1 linuxuser')

    expect(w.calls.find((c) => c.url.endsWith('/backup-schedule'))!.body).toEqual({ type: 'daily', hour: 7 })
    const dns = w.calls.find((c) => c.method === 'POST' && c.url.endsWith('/dns_records'))!
    expect(dns.url).toBe('https://api.cloudflare.com/client/v4/zones/zone1/dns_records')
    expect(dns.body).toMatchObject({ type: 'A', name: 'leif.gethavn.ai', content: '45.77.1.2', proxied: false })

    // Waited through ssh-refused and running before enabling setup.
    expect(w.sshCalls.filter((c) => c.includes('cloud-init status'))).toHaveLength(3)
    // New boxes run from root-owned /opt/havn (card #308); the cd still happens as root.
    expect(w.sshCalls.at(-1)).toBe('45.77.1.2 sudo node /opt/havn/dist/scripts/hosted/enable-setup.js leif.gethavn.ai')
    // The service account has no SSH login. Poll and perform privileged steps as havn-admin.
    expect(w.sshUsers.at(-1)).toBe('havn-admin')
    expect(w.sshUsers.slice(0, -1).every((u) => u === 'havn-admin')).toBe(true)
  })

  it('gives the box its own maps token after install, and a maps failure does not stop provisioning (card #266)', async () => {
    const w = world()
    const connected: string[] = []
    w.deps.connectMaps = async (box, host) => void connected.push(`${box}@${host}`)
    await provision(spec(), w.deps)
    expect(connected).toEqual(['havn-leif@45.77.1.2'])
    expect(w.log).toContain('Maps: havn-leif has its own maps proxy token.')

    const w2 = world()
    w2.deps.connectMaps = async () => { throw new Error('proxy refused (401)') }
    const r = await provision(spec(), w2.deps)
    expect(r.link).toContain('/setup?token=')
    expect(w2.log.some((l) => l.includes('npm run maps-token -- issue havn-leif 45.77.1.2'))).toBe(true)
  })

  it('registers the box with the sign-in relay after install, before web setup, and a relay failure does not stop provisioning (card #216)', async () => {
    const w = world()
    const order: string[] = []
    w.deps.connectMaps = async () => void order.push('maps')
    w.deps.connectRelay = async (box, host, address) => void order.push(`relay ${box}@${host} ${address}`)
    const ssh = w.deps.ssh
    w.deps.ssh = async (host, command, user) => {
      if (command.includes('enable-setup.js')) order.push('enable-setup')
      return ssh(host, command, user)
    }
    await provision(spec(), w.deps)
    expect(order).toEqual(['maps', 'relay havn-leif@45.77.1.2 leif.gethavn.ai', 'enable-setup'])
    expect(w.log.some((l) => l.startsWith('Sign-in relay: havn-leif is registered'))).toBe(true)

    const w2 = world()
    w2.deps.connectRelay = async () => { throw new Error('The sign-in relay refused (401)') }
    const r = await provision(spec(), w2.deps)
    expect(r.link).toContain('/setup?token=')
    expect(w2.log.some((l) => l.includes('npm run relay-box -- register havn-leif 45.77.1.2 leif.gethavn.ai'))).toBe(true)

    const w3 = world()
    await provision(spec(), w3.deps)
    expect(w3.log).toContain('Sign-in relay: HAVN_CONNECT_ADMIN_TOKEN not set, so /connect is off on this box for now.')
  })

  it.skipIf(!CAN_RUN_BOX_SCRIPTS)('the real maps and relay scripts leave no .env, so enable-setup still turns web setup on (cards #301, #216)', async () => {
    const box = fakeBox()
    try {
      const w = world()
      const ssh = w.deps.ssh
      // enable-setup refuses a box with a .env, as the real one does.
      w.deps.ssh = async (host, command, user) =>
        command.includes('enable-setup.js') && box.env() !== null
          ? { code: 1, stdout: '', stderr: 'This box is already set up (.env exists).' }
          : ssh(host, command, user)
      const runOnBox = async (_host: string, script: string) => box.run(script)
      const okFetch = (answer: unknown) => (async () => new Response(JSON.stringify(answer), { status: 200 })) as unknown as typeof fetch
      w.deps.connectMaps = (b, host) =>
        // Before setup there is no /etc/havn/havn.env, so the probe says old (card #308).
        connectBox({ url: 'https://maps.example', adminToken: 'm', fetch: okFetch({ token: 'maps-tok' }) }, b, host, runOnBox,
          async (_h, script) => (script === LAYOUT_PROBE ? { code: 0, out: 'old\n' } : { code: 1, out: '' }))
      w.deps.connectRelay = async (b, host, address) =>
        void (await connectRelayBox(
          { url: 'https://connect.example', adminToken: 'r', fetch: okFetch({ box: b, origin: `https://${address}`, label: 'L', handoffKey: 'h'.repeat(43) }) },
          b, host, address, 'L', runOnBox,
        ))
      const r = await provision(spec(), w.deps)
      expect(r.link).toContain('/setup?token=')
      expect(box.env()).toBeNull()
      expect(Object.keys(box.vault()).sort()).toEqual(['CONNECT_BOX_ID', 'CONNECT_HANDOFF_KEY', 'CONNECT_RELAY_URL', 'MAPS_PROXY_TOKEN', 'MAPS_PROXY_URL'])
    } finally {
      box.cleanup()
    }
  })

  it('takes --label for the sign-in page and refuses one the relay would refuse', () => {
    const base = ['--client', 'leif', '--country', 'us', '--ssh-key', KEY]
    expect(parseProvisionArgs([...base, '--name', 'Leif']).label).toBe('Havn assistant for Leif')
    expect(parseProvisionArgs(base).label).toBe('Havn assistant (leif)')
    expect(parseProvisionArgs([...base, '--label', "Leif's assistant"]).label).toBe("Leif's assistant")
    expect(() => parseProvisionArgs([...base, '--label', 'A & B'])).toThrow(/--label/)
  })

  it('puts Canadian clients in Toronto', async () => {
    const w = world()
    const r = await provision(spec({ country: 'ca', timezone: 'America/Toronto' }), w.deps)
    expect(r.region).toBe('yto')
  })

  it('spends nothing when the name is taken on Vultr or in DNS', async () => {
    for (const opt of [{ existingInstance: true }, { existingDns: true }]) {
      const w = world(opt)
      await expect(provision(spec(), w.deps)).rejects.toThrow(/already/)
      expect(w.calls.some((c) => c.method === 'POST')).toBe(false)
    }
  })

  it('spends nothing on a bad name or key', async () => {
    const w = world()
    await expect(provision(spec({ client: 'www' }), w.deps)).rejects.toThrow(/reserved/)
    await expect(provision(spec({ sshPublicKey: 'nope' }), w.deps)).rejects.toThrow()
    expect(w.calls.some((c) => c.method === 'POST')).toBe(false)
  })

  it('names the billing server when first boot fails', async () => {
    const w = world({ bootStatus: 'error' })
    await expect(provision(spec(), w.deps)).rejects.toThrow(/first boot failed[\s\S]*inst-1/)
  })

  it('treats a finished boot without the provisioned marker as a failure', async () => {
    const w = world({ notProvisioned: true })
    await expect(provision(spec(), w.deps)).rejects.toThrow(/not marked provisioned/)
  })

  it('fails clearly when enable-setup prints no link', async () => {
    const w = world({ enableCode: 1, enableOutput: 'Refusing: .env exists' })
    await expect(provision(spec(), w.deps)).rejects.toThrow(/did not produce a link[\s\S]*Refusing[\s\S]*inst-1/)
  })
})

describe('link and email', () => {
  it('only accepts a link for this address', () => {
    const out = `x\n  https://evil.example/setup?token=${TOKEN}\n  https://leif.gethavn.ai/setup?token=${TOKEN}\n`
    expect(extractSetupLink(out, 'leif.gethavn.ai')).toBe(`https://leif.gethavn.ai/setup?token=${TOKEN}`)
    expect(extractSetupLink('nothing here', 'leif.gethavn.ai')).toBeNull()
    expect(extractSetupLink(`https://leifXgethavn.ai/setup?token=${TOKEN}`, 'leif.gethavn.ai')).toBeNull()
  })

  it('writes a plain email with the link and no em dashes', () => {
    const text = clientEmail({ clientName: 'Leif', link: 'https://leif.gethavn.ai/setup?token=abc' })
    expect(text).toContain('Hi Leif,')
    expect(text).toContain('https://leif.gethavn.ai/setup?token=abc')
    expect(text).toMatch(/48 hours/)
    expect(text).not.toContain('—')
  })
})

describe('CLI arguments', () => {
  it('defaults the timezone by country and lowercases the client', () => {
    const us = parseProvisionArgs(['--client', 'Leif', '--country', 'us', '--ssh-key', KEY])
    expect(us.spec).toMatchObject({ client: 'leif', country: 'us', timezone: 'America/New_York' })
    const ca = parseProvisionArgs(['--client', 'smith', '--country', 'ca', '--ssh-key', KEY, '--name', 'Jo', '--dry-run'])
    expect(ca.spec.timezone).toBe('America/Toronto')
    expect(ca.name).toBe('Jo')
    expect(ca.dryRun).toBe(true)
  })

  it('requires client, country and key', () => {
    expect(() => parseProvisionArgs(['--client', 'leif', '--country', 'us'])).toThrow(/--ssh-key is required/)
    expect(() => parseProvisionArgs(['--bogus'])).toThrow(/Unknown option/)
  })
})

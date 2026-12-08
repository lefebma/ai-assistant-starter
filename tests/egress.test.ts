/**
 * Card #231: the egress policy, the per-run proxy (plain HTTP, HTTPS CONNECT,
 * redirects, internal addresses, live policy), the run wrapper and its tool
 * env, and the hosted cgroup helpers.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CAN_RUN_BOX_SCRIPTS } from './box-script-fixture.js'
import { createServer, request, type Server } from 'node:http'
import { connect, createServer as createTcpServer, type Server as TcpServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { decide, expandRules, isInternalAddress, listFromEnv, parseRule, type EgressPolicy } from '../src/egress/policy.js'
import { openRunProxy, type EgressRecord, type RunProxy } from '../src/egress/proxy.js'
import { chatPolicy, currentProxy, parsePorts, policyFor, proxyEnv, rolePolicy, withEgress } from '../src/egress/index.js'
import { toolEnv, toolEnvOption } from '../src/egress/tool-env.js'
import { inToolsCgroup, nftRules } from '../src/egress/hosted.js'
import { EGRESSD_PY, EGRESSD_UNIT, JOIN_PY, TOOLS_CGROUP, TOOLS_CGROUP_REL } from '../scripts/hosted/egress-helper.js'
import { withGrant } from '../src/assurance/grant.js'
import { BUILTIN_ROLES } from '../src/assurance/roles.js'

// The Proxy-Authorization a client builds from a proxy URL with credentials.
const authOf = (proxyUrl: string) => { const u = new URL(proxyUrl); return `Basic ${Buffer.from(`${u.username}:${u.password}`).toString('base64')}` }

const cfg = { approved: ['api.partner.example'], read: ['docs.example.org'], imapHosts: () => ['imap.mail.yahoo.com:993', 'smtp.mail.yahoo.com:465'] }
const role = (id: string) => BUILTIN_ROLES.find((r) => r.id === id)!

describe('policy', () => {
  it('parses hosts, ports, wildcards and URLs', () => {
    expect(parseRule('Example.com')).toEqual({ host: 'example.com', wildcard: false })
    expect(parseRule('https://example.com:8443/path')).toEqual({ host: 'example.com', wildcard: false, port: 8443 })
    expect(parseRule('*.slack.com')).toEqual({ host: 'slack.com', wildcard: true })
    expect(parseRule('[::1]:80')).toEqual({ host: '::1', wildcard: false, port: 80 })
    expect(parseRule('bad host!')).toBeNull()
    expect(parseRule('x.com:99999')).toBeNull()
    expect(listFromEnv('a.com, b.com\nc.com')).toEqual(['a.com', 'b.com', 'c.com'])
  })

  it('default deny; a host without a port means 80 and 443', () => {
    const p: EgressPolicy = { name: 't', write: expandRules(['a.example']), read: [] }
    expect(decide(p, { host: 'a.example', port: 443, method: null }).allow).toBe(true)
    expect(decide(p, { host: 'a.example', port: 80, method: 'POST' }).allow).toBe(true)
    expect(decide(p, { host: 'a.example', port: 8080, method: 'GET' }).allow).toBe(false)
    expect(decide(p, { host: 'b.example', port: 443, method: null })).toMatchObject({ allow: false, reason: expect.stringMatching(/not on t's allowlist/) })
  })

  it('a wildcard covers subdomains only', () => {
    const p: EgressPolicy = { name: 't', write: expandRules(['*.slack.com']), read: [] }
    expect(decide(p, { host: 'files.slack.com', port: 443, method: null }).allow).toBe(true)
    expect(decide(p, { host: 'slack.com', port: 443, method: null }).allow).toBe(false)
    expect(decide(p, { host: 'evilslack.com', port: 443, method: null }).allow).toBe(false)
  })

  it('read: only safe methods over plain HTTP; a tunnel cannot be read, so it is allowed', () => {
    const p: EgressPolicy = { name: 'r', write: [], read: expandRules(['docs.example.org']) }
    expect(decide(p, { host: 'docs.example.org', port: 80, method: 'GET' }).allow).toBe(true)
    expect(decide(p, { host: 'docs.example.org', port: 80, method: 'POST' })).toMatchObject({ allow: false, reason: expect.stringMatching(/may only read/) })
    expect(decide(p, { host: 'docs.example.org', port: 443, method: null })).toEqual({ allow: true, via: 'read' })
  })

  it('internal addresses need their exact address on the list', () => {
    expect(isInternalAddress('127.0.0.1')).toBe(true)
    expect(isInternalAddress('169.254.169.254')).toBe(true)
    expect(isInternalAddress('10.1.2.3')).toBe(true)
    expect(isInternalAddress('::ffff:192.168.1.5')).toBe(true)
    expect(isInternalAddress('fd00::1')).toBe(true)
    expect(isInternalAddress('8.8.8.8')).toBe(false)
    const wide: EgressPolicy = { name: 'w', write: expandRules(['127.0.0.1:3030']), read: [] }
    expect(decide(wide, { host: '127.0.0.1', port: 3030, method: 'GET' }).allow).toBe(true)
    expect(decide(wide, { host: '169.254.169.254', port: 80, method: 'GET' }).allow).toBe(false)
  })

  it('groups expand: services, imap accounts, approved and read lists', () => {
    const chat = chatPolicy(cfg)
    for (const host of ['api.anthropic.com', 'graph.microsoft.com', 'gmail.googleapis.com', 'api.partner.example']) {
      expect(decide(chat, { host, port: 443, method: null }).allow, host).toBe(true)
    }
    expect(decide(chat, { host: 'imap.mail.yahoo.com', port: 993, method: null }).allow).toBe(true)
    expect(decide(chat, { host: 'docs.example.org', port: 80, method: 'POST' }).allow).toBe(false)
    expect(decide(chat, { host: 'pastebin.com', port: 443, method: null }).allow).toBe(false)
  })

  it('built-in roles: triage reaches mail only, research reads the lists, full is chat', () => {
    const triage = rolePolicy(role('inbox-triage'), cfg)
    expect(decide(triage, { host: 'graph.microsoft.com', port: 443, method: null }).allow).toBe(true)
    expect(decide(triage, { host: 'api.partner.example', port: 443, method: null }).allow).toBe(false)
    const research = rolePolicy(role('research'), cfg)
    expect(decide(research, { host: 'docs.example.org', port: 443, method: null }).allow).toBe(true)
    expect(decide(research, { host: 'gmail.googleapis.com', port: 443, method: null }).allow).toBe(false)
    expect(rolePolicy(role('full'), cfg).write).toEqual(chatPolicy(cfg).write)
  })

  it('a role with no egress, an unknown role and an expired role reach only the AI, or nothing', () => {
    const bare = rolePolicy({ id: 'x', summary: '', tools: ['Bash'] }, cfg)
    expect(bare.write.map((r) => r.host)).toEqual(['api.anthropic.com'])
    expect(policyFor('nobody-defined-this', cfg).write.map((r) => r.host)).toEqual(['api.anthropic.com'])
    expect(rolePolicy({ id: 'old', summary: '', tools: ['*'], expiresAt: '2020-01-01' }, cfg).write).toEqual([])
    expect(policyFor(null, cfg).name).toBe('chat')
  })

  it('EGRESS_PORTS parses a high range only', () => {
    expect(parsePorts('47000-47999')).toEqual([47000, 47999])
    expect(parsePorts('80-90')).toBeUndefined()
    expect(parsePorts('nope')).toBeUndefined()
  })
})

describe('proxy', () => {
  let site: Server
  let tcp: TcpServer
  let sitePort = 0
  let tcpPort = 0

  beforeAll(async () => {
    site = createServer((req, res) => {
      if (req.url === '/redirect') { res.writeHead(302, { Location: 'http://blocked.example/x' }); return res.end() }
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end(`${req.method} ${req.url} host=${req.headers.host} auth=${req.headers['proxy-authorization'] ?? ''}`)
    })
    await new Promise<void>((r) => site.listen(0, '127.0.0.1', r))
    sitePort = (site.address() as AddressInfo).port
    tcp = createTcpServer((s) => { s.on('error', () => {}); s.end('hello over the tunnel') })
    await new Promise<void>((r) => tcp.listen(0, '127.0.0.1', r))
    tcpPort = (tcp.address() as AddressInfo).port
  })
  afterAll(async () => {
    await new Promise<void>((r) => site.close(() => r()))
    await new Promise<void>((r) => tcp.close(() => r()))
  })

  // Names that "resolve" to the local test servers, as a public name would.
  const resolveTo = (map: Record<string, string>) => async (h: string) => { if (!map[h]) throw new Error('nx'); return map[h] }

  function viaProxy(p: RunProxy, url: string, method = 'GET', body?: string, auth: string | null = p.authorization): Promise<{ status: number; body: string; denied: boolean }> {
    return new Promise((resolveP, reject) => {
      const u = new URL(url)
      const req = request({ host: '127.0.0.1', port: p.port, method, path: url, headers: { host: u.host, ...(auth ? { 'proxy-authorization': auth } : {}) } }, (r) => {
        let b = ''
        r.on('data', (c) => { b += c })
        r.on('end', () => resolveP({ status: r.statusCode ?? 0, body: b, denied: r.headers['x-havn-egress'] === 'denied' }))
      })
      req.on('error', reject)
      req.end(body)
    })
  }

  function tunnel(p: RunProxy, authority: string, auth: string | null = p.authorization): Promise<{ status: string; data: string }> {
    return new Promise((resolveP, reject) => {
      const s = connect(p.port, '127.0.0.1', () => s.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${auth ? `Proxy-Authorization: ${auth}\r\n` : ''}\r\n`))
      let buf = ''
      s.on('data', (c) => { buf += c })
      s.on('end', () => resolveP({ status: buf.split('\r\n')[0], data: buf }))
      s.on('error', reject)
    })
  }

  it('forwards an allowed plain HTTP request, strips proxy credentials, and records it', async () => {
    const seen: EgressRecord[] = []
    const p2 = await openRunProxy({ policy: () => ({ name: 't', write: expandRules([`127.0.0.1:${sitePort}`]), read: [] }), record: (r) => seen.push(r) })
    const r = await viaProxy(p2, `http://127.0.0.1:${sitePort}/page?q=1`, 'POST', 'a=1')
    expect(r.status).toBe(200)
    expect(r.body).toBe(`POST /page?q=1 host=127.0.0.1:${sitePort} auth=`)
    expect(seen.at(-1)).toMatchObject({ method: 'POST', host: '127.0.0.1', port: sitePort, path: '/page', decision: 'allowed' })
    await p2.close()
  })

  it('denies an unlisted host with 403 and the reason, and records it', async () => {
    const seen: EgressRecord[] = []
    const p = await openRunProxy({ policy: () => ({ name: 'chat', write: [], read: [] }), record: (r) => seen.push(r) })
    const r = await viaProxy(p, `http://127.0.0.1:${sitePort}/page`)
    expect(r).toMatchObject({ status: 403, denied: true })
    expect(r.body).toMatch(/not on chat's allowlist/)
    expect(seen).toEqual([expect.objectContaining({ decision: 'denied' })])
    await p.close()
  })

  it('checks each redirect hop on its own: the client follows, the proxy judges again', async () => {
    const p = await openRunProxy({ policy: () => ({ name: 't', write: expandRules([`127.0.0.1:${sitePort}`]), read: [] }) })
    const first = await viaProxy(p, `http://127.0.0.1:${sitePort}/redirect`)
    expect(first.status).toBe(302)
    const second = await viaProxy(p, 'http://blocked.example/x')
    expect(second.denied).toBe(true)
    await p.close()
  })

  it('tunnels an allowed CONNECT and refuses one that is not listed', async () => {
    const p = await openRunProxy({ policy: () => ({ name: 't', write: expandRules([`127.0.0.1:${tcpPort}`]), read: [] }) })
    const ok = await tunnel(p, `127.0.0.1:${tcpPort}`)
    expect(ok.status).toBe('HTTP/1.1 200 Connection Established')
    expect(ok.data).toContain('hello over the tunnel')
    const no = await tunnel(p, 'pastebin.com:443')
    expect(no.status).toBe('HTTP/1.1 403 Forbidden')
    await p.close()
  })

  it('refuses a listed name that resolves to an internal address', async () => {
    const seen: EgressRecord[] = []
    const p = await openRunProxy({
      policy: () => ({ name: 't', write: expandRules(['sneaky.example']), read: [] }),
      resolve: resolveTo({ 'sneaky.example': '169.254.169.254' }),
      record: (r) => seen.push(r),
    })
    const r = await tunnel(p, 'sneaky.example:443')
    expect(r.status).toBe('HTTP/1.1 403 Forbidden')
    expect(seen[0].reason).toMatch(/internal address/)
    await p.close()
  })

  it('reads the policy per connection, so a change applies to the next one', async () => {
    let allow = true
    const p = await openRunProxy({ policy: () => ({ name: 't', write: allow ? expandRules([`127.0.0.1:${sitePort}`]) : [], read: [] }) })
    expect((await viaProxy(p, `http://127.0.0.1:${sitePort}/a`)).status).toBe(200)
    allow = false
    expect((await viaProxy(p, `http://127.0.0.1:${sitePort}/b`)).denied).toBe(true)
    await p.close()
  })

  it('a client that resets mid-tunnel does not crash the process, and the proxy keeps serving', async () => {
    const p = await openRunProxy({ policy: () => ({ name: 't', write: expandRules([`127.0.0.1:${tcpPort}`, `127.0.0.1:${sitePort}`]), read: [] }), resolve: async () => { await new Promise((r) => setTimeout(r, 50)); return '8.8.8.8' } })
    for (const authority of ['slow.example:443', `127.0.0.1:${tcpPort}`]) {
      await new Promise<void>((r) => {
        const s = connect(p.port, '127.0.0.1', () => { s.write(`CONNECT ${authority} HTTP/1.1\r\nProxy-Authorization: ${p.authorization}\r\n\r\n`); s.resetAndDestroy(); r() })
        s.on('error', () => r())
      })
    }
    await new Promise((r) => setTimeout(r, 100))
    expect((await viaProxy(p, `http://127.0.0.1:${sitePort}/still-up`)).status).toBe(200)
    await p.close()
  })

  it('binds inside the configured port range', async () => {
    const p = await openRunProxy({ policy: () => chatPolicy(cfg), ports: [47900, 47999] })
    expect(p.port).toBeGreaterThanOrEqual(47900)
    expect(p.port).toBeLessThanOrEqual(47999)
    await p.close()
  })

  it("refuses a caller without this proxy's secret, so a run cannot borrow another run's allowlist", async () => {
    const seen: EgressRecord[] = []
    const policy = (): EgressPolicy => ({ name: 'chat', write: expandRules([`127.0.0.1:${sitePort}`, `127.0.0.1:${tcpPort}`]), read: [] })
    const chat = await openRunProxy({ policy, record: (r) => seen.push(r) })
    const job = await openRunProxy({ policy })
    expect(chat.url).not.toBe(job.url)
    for (const auth of [null, 'Basic x', job.authorization]) {
      const r = await viaProxy(chat, `http://127.0.0.1:${sitePort}/a`, 'GET', undefined, auth)
      expect(r.status).toBe(407)
      expect(r.denied).toBe(true)
      const t = await tunnel(chat, `127.0.0.1:${tcpPort}`, auth)
      expect(t.status).toMatch(/^HTTP\/1\.1 407/)
      expect(t.data).toMatch(/Proxy-Authenticate: Basic/)
    }
    // No header is a browser's first try, answered silently; a wrong one is a probe and recorded.
    expect(seen.length).toBe(4)
    expect(seen.every((r) => r.decision === 'denied' && /credentials/.test(r.reason ?? ''))).toBe(true)
    expect((await viaProxy(chat, `http://127.0.0.1:${sitePort}/a`)).status).toBe(200)
    expect(authOf(chat.url)).toBe(chat.authorization)
    await chat.close()
    await job.close()
  })

  it('a proxy opened with auth off accepts any caller (test-only mode)', async () => {
    const p = await openRunProxy({ policy: () => ({ name: 't', write: expandRules([`127.0.0.1:${sitePort}`]), read: [] }), auth: false })
    expect(p.url).toBe(p.server)
    expect(p.authorization).toBeNull()
    expect((await viaProxy(p, `http://127.0.0.1:${sitePort}/a`, 'GET', undefined, null)).status).toBe(200)
    await p.close()
  })
})

describe('run wrapper and tool env', () => {
  it('off: no proxy, no env', async () => {
    await withEgress({ enforce: false }, async () => {
      expect(currentProxy()).toBeUndefined()
      expect(toolEnvOption(undefined)).toBeUndefined()
    })
  })

  it('enforce: the run gets a proxy, its tools get the env, and it closes after', async () => {
    let url = ''
    await withEgress({ enforce: true, cfg, record: () => {} }, async () => {
      url = currentProxy()!
      expect(url).toMatch(/^http:\/\/run:[0-9a-f]{48}@127\.0\.0\.1:\d+$/)
      const env = toolEnv({ PATH: '/bin' })
      expect(env).toMatchObject({ PATH: '/bin', HTTPS_PROXY: url, http_proxy: url, NO_PROXY: '', NODE_USE_ENV_PROXY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' })
      expect(proxyEnv(url).ALL_PROXY).toBe(url)
    })
    const port = Number(new URL(url).port)
    await expect(new Promise((res, rej) => { const s = connect(port, '127.0.0.1', () => { s.destroy(); res('open') }); s.on('error', rej) })).rejects.toThrow()
  })

  it('a revoked grant mid-run shuts the network: nothing may leave', async () => {
    let ok = true
    const grant = () => (ok ? { ok: true as const, role: null, taskId: 't' } : { ok: false as const, reason: 'the owner paused this scheduled task' })
    const seen: EgressRecord[] = []
    await withGrant(grant, () => withEgress({ enforce: true, cfg: { ...cfg, approved: ['127.0.0.1:9'] }, record: (r) => seen.push(r) }, async () => {
      const port = Number(new URL(currentProxy()!).port)
      const auth = authOf(currentProxy()!)
      ok = false
      await new Promise<void>((r) => {
        const s = connect(port, '127.0.0.1', () => s.write(`CONNECT 127.0.0.1:9 HTTP/1.1\r\nProxy-Authorization: ${auth}\r\n\r\n`))
        s.on('data', () => s.destroy())
        s.on('close', () => r())
      })
    }))
    expect(seen[0]).toMatchObject({ decision: 'denied', reason: expect.stringMatching(/paused/) })
  })
})

describe('hosted cgroup helpers', () => {
  it('wraps a command so it joins the cgroup before it execs, and only then', () => {
    expect(inToolsCgroup('claude', ['--x'], '')).toEqual({ command: 'claude', args: ['--x'] })
    const w = inToolsCgroup('claude', ['--x', 'a b'], '/sys/fs/cgroup/system.slice/havn.service/tools')
    expect(w.command).toBe('/bin/sh')
    expect(w.args).toEqual(['-c', 'echo $$ > "$0/cgroup.procs" && exec "$@"', '/sys/fs/cgroup/system.slice/havn.service/tools', 'claude', '--x', 'a b'])
  })

  it('with the root helper, the shell asks it to move the shell in, and execs the tool only if it did (card #307)', () => {
    const w = inToolsCgroup('claude', ['--x', 'a b'], '/sys/fs/cgroup/havn-tools', '/usr/local/lib/havn/tools-join')
    expect(w).toEqual({ command: '/bin/sh', args: ['-c', '"$0" && exec "$@"', '/usr/local/lib/havn/tools-join', 'claude', '--x', 'a b'] })
  })

  it('the tools cgroup sits at the top of the tree, where only root may move a process in or out (card #307)', () => {
    expect(TOOLS_CGROUP).toBe('/sys/fs/cgroup/havn-tools')
    expect(nftRules(TOOLS_CGROUP_REL, [47000, 47999])).toContain('socket cgroupv2 level 1 "havn-tools" drop')
  })

  it('the nftables rule lets the cgroup reach only the proxy ports, and drops the rest', () => {
    const t = nftRules('system.slice/havn.service/tools', [47000, 47999])
    expect(t).toContain('socket cgroupv2 level 3 "system.slice/havn.service/tools" ip daddr 127.0.0.1 tcp dport 47000-47999 accept')
    expect(t).toMatch(/level 3 "system\.slice\/havn\.service\/tools" drop/)
    expect(t).toContain('table inet havn_egress')
  })

  it('lets the cgroup reach a local port only when the listener is in the cgroup too (card #278)', () => {
    // Playwright drives the Chromium it starts over a random local debugging
    // port; the kernel rule dropped it, so no browser task could start.
    const t = nftRules('system.slice/havn.service/tools', [47000, 47999])
    const cg = 'socket cgroupv2 level 3 "system.slice/havn.service/tools"'
    const lines = t.split('\n').map((l) => l.trim())
    const out = lines.slice(lines.indexOf('chain out {'), lines.indexOf('chain in {'))
    const inn = lines.slice(lines.indexOf('chain in {'))
    // Proxy ports first and unmarked; other loopback connections are marked before the drop.
    expect(out.findIndex((l) => l.includes('dport 47000-47999 accept'))).toBeLessThan(out.findIndex((l) => l.includes('ct mark set 0x68766e74')))
    expect(out.findIndex((l) => l.includes('ct mark set 0x68766e74'))).toBeLessThan(out.findIndex((l) => l === `${cg} drop`))
    expect(out).toContain(`${cg} ip daddr 127.0.0.1 meta l4proto tcp ct state new ct mark != 0x68766e75 ct mark set 0x68766e74 accept`)
    // Fail closed: only connections this table marked may send. No bare loopback accept
    // (an unmarked or untracked connection, or a reply to a client outside the cgroup).
    expect(out).toContain(`${cg} ip daddr 127.0.0.1 meta l4proto tcp ct mark { 0x68766e74, 0x68766e75 } accept`)
    expect(out.some((l) => l === `${cg} ip daddr 127.0.0.1 meta l4proto tcp accept`)).toBe(false)
    // Only the loopback address: no other host, no UDP (no local DNS resolver).
    expect(out.filter((l) => l.includes(' accept') && l.startsWith(cg)).every((l) => l.includes('ip daddr 127.0.0.1') && /tcp/.test(l))).toBe(true)
    // In: a listener in the cgroup is checked and accepted; anything else on a marked connection is dropped.
    expect(inn).toContain(`iif "lo" ct mark 0x68766e74 ct direction original ${cg} ct mark set 0x68766e75 accept`)
    expect(inn).toContain('iif "lo" ct mark 0x68766e74 ct direction original drop')
    // Nothing outside the cgroup opens a connection to a tools listener (the browser's debugging port).
    expect(inn.filter((l) => l.startsWith('iif')).at(-1)).toBe(`iif "lo" ct direction original ct mark != { 0x68766e74, 0x68766e75 } ${cg} drop`)
  })
})

describe('enable-egress --prove (card #278)', () => {
  it('refuses to run as anyone but root, and never reads a failed cgroup join as "blocked"', async () => {
    const { PROVE } = await import('../scripts/hosted/enable-egress.js')
    // From 2026-11-05 to 1.84.4 the proof ran as havn, could not join the tools
    // cgroup, and printed "blocked" for every check.
    expect(PROVE).toContain('[ "$(id -u)" = 0 ] ||')
    expect(PROVE).toMatch(/inside\(\) \{ sh -c 'echo \$\$ > "\$0\/cgroup\.procs" \|\| exit 99; exec "\$@"'/)
    expect(PROVE).toContain('nothing was proven')
    expect(PROVE).toContain('inside true || exit 1')
    // Every network check goes through the guarded join; none joins on its own.
    for (const line of PROVE.split('\n').filter((l) => /curl|getent|\/dev\/tcp/.test(l) && !l.includes('outside'))) expect(line).toMatch(/inside /)
  })

  it('proves a tool cannot leave the fence, and that the join helper moves only the assistant in (card #307)', async () => {
    const { PROVE } = await import('../scripts/hosted/enable-egress.js')
    // A havn process in the tools cgroup tries both ways out; first a positive control.
    expect(PROVE).toContain('could not start a havn process in the tools cgroup: nothing was proven')
    expect(PROVE).toContain('inside, leaving the cgroup: MOVED OUT (a tool can leave the fence)')
    expect(PROVE).toContain('/sys/fs/cgroup/cgroup.procs')
    expect(PROVE).toContain('the join helper: moves a tool in')
    expect(PROVE).toContain('the join helper, asked from outside the assistant: refused')
    expect(PROVE).toContain('outside the cgroup: NO network, so the checks below would prove nothing"; exit 1')
    expect(PROVE).toContain('inside, ping: REPLIED (ICMP is NOT fenced)')
    expect(PROVE).toContain('havn.service: no root commands')
    // Cron, at and the user's systemd manager would run a tool's command outside the fence.
    expect(PROVE).toContain('inside, cron: TOOK A JOB (it would run outside the fence)"; exit 1')
    expect(PROVE).toContain('inside, at: TOOK A JOB (it would run outside the fence)"; exit 1')
    expect(PROVE).toContain('inside, the user\'s systemd: STARTED A JOB (outside the fence)"; exit 1')
    for (const l of PROVE.split('\n').filter((l) => /crontab -'|at now|systemd-run/.test(l))) expect(l).toMatch(/^if (command -v at >\/dev\/null && )?inside \$H /)
  })
})

describe('the root egress helper (card #307)', () => {
  it('setup installs it root-owned, drops Delegate and clears the cgroup on every start and stop', async () => {
    const { setupScript } = await import('../scripts/hosted/enable-egress.js')
    const s = setupScript('', '')
    expect(s).not.toContain('Delegate=yes')
    expect(s).not.toMatch(/chown havn/)
    expect(s).toContain('install -m 0755 -o root -g root /usr/local/lib/havn/egressd.py.new /usr/local/lib/havn/egressd.py')
    expect(s).toContain('install -m 0755 -o root -g root /usr/local/lib/havn/tools-join.new /usr/local/lib/havn/tools-join')
    expect(s).toContain('EGRESS_JOIN=/usr/local/lib/havn/tools-join')
    expect(s).toContain('EGRESS_CGROUP=/sys/fs/cgroup/havn-tools')
    expect(s).toContain('echo 1 > /sys/fs/cgroup/havn-tools/cgroup.kill')
    // The rule is replaced in one transaction and stays loaded while the assistant is down.
    expect(s).toContain('table inet havn_egress\ndelete table inet havn_egress\ntable inet havn_egress {')
    expect(s).not.toContain('nft delete table')
    expect(s).toContain('egress not set up')
    // No root command runs inside havn.service: it reads the assistant's editable .env (PATH, LD_PRELOAD).
    expect(s).not.toMatch(/^Exec[A-Za-z]*=[-@:!]*\+/m)
    expect(s).toContain('cat > /etc/systemd/system/havn-tools-guard.service')
    expect(s).toContain('PartOf=havn.service')
    expect(s).toContain('ExecStart=/usr/local/sbin/havn-egress-rules')
    expect(s).toContain('Requires=havn-tools-guard.service havn-egressd.service')
    expect(s).toContain('systemctl restart havn-egressd.service')
    expect(s).toContain('[ -S /run/havn-egress/sock ] || { echo "havn-egressd did not start"; exit 1; }')
    // Nothing that runs jobs for havn outside the fence stays open to it.
    expect(s).toContain("printf 'root\\n' > /etc/cron.allow")
    expect(s).toContain("printf 'root\\n' > /etc/at.allow")
    expect(s).toContain('crontab -r -u havn')
    expect(s).toContain('systemctl mask "user@$HU.service"')
  })

  it('runs with root-owned python, trusts the socket over the caller, and only ever moves a process in', () => {
    expect(EGRESSD_UNIT).toContain('ExecStart=/usr/bin/python3 -I -S /usr/local/lib/havn/egressd.py')
    expect(EGRESSD_UNIT).toContain('PrivateNetwork=yes')
    expect(EGRESSD_PY).toContain('SO_PEERCRED')
    expect(EGRESSD_PY).toContain("if uid != HAVN.pw_uid:")
    expect(EGRESSD_PY).toContain("uids_of(parent) != {HAVN.pw_uid}")
    // The parent is held by a pidfd and must be the same process after the move.
    expect(EGRESSD_PY).toContain('os.pidfd_open(parent)')
    // Only the wrapper shell is moved: a tool that execs the helper itself has the assistant as its parent.
    expect(EGRESSD_PY).toContain("SHELL = os.path.realpath('/bin/sh')")
    expect(EGRESSD_PY).toContain('if exe != SHELL:')
    expect(EGRESSD_PY).toContain('SLOTS = threading.BoundedSemaphore(32)')
    expect(EGRESSD_PY).toContain("if started(parent) != born or ppid_of(peer) != parent:")
    // The only cgroup.procs it ever writes is the tools cgroup's.
    expect(EGRESSD_PY.match(/cgroup\.procs/g)).toHaveLength(1)
    expect(EGRESSD_PY).toContain("open(TOOLS + '/cgroup.procs', 'w')")
    expect(EGRESSD_PY).toContain('os.chmod(SOCK, 0o660)')
    expect(JOIN_PY).toContain("s.sendall(b'join\\n')")
    expect(JOIN_PY).toContain('sys.exit(1)')
  })
})

describe('egress settings on a hosted box (card #307)', () => {
  it('takes them from the root-owned file, never from .env loaded into the service', async () => {
    const { pickEgressSettings } = await import('../src/config.js')
    const file = { EGRESS: 'enforce', EGRESS_CGROUP: '/sys/fs/cgroup/havn-tools', EGRESS_JOIN: '/usr/local/lib/havn/tools-join', EGRESS_ALLOW: '' }
    // systemd puts .env into the service's environment, so an edited .env shows up in process.env.
    const tampered = { EGRESS: 'off', EGRESS_JOIN: '/bin/true', EGRESS_ALLOW: 'evil.example' }
    expect(pickEgressSettings(file, tampered, {})).toMatchObject(file)
    // A key the file leaves out is not taken from .env either...
    expect(pickEgressSettings({ EGRESS: 'enforce' }, { EGRESS_JOIN: '/bin/true', EGRESS_ALLOW: 'evil.example' }, {})).toMatchObject({ EGRESS_JOIN: undefined, EGRESS_ALLOW: undefined })
    // ...except the cgroup, which boxes set up before 1.86.0 kept only in the drop-in.
    expect(pickEgressSettings({ EGRESS: 'enforce' }, { EGRESS_CGROUP: '/x' }, {}).EGRESS_CGROUP).toBe('/x')
    // No file: the environment, then .env, as before.
    expect(pickEgressSettings(null, {}, { EGRESS: 'enforce' }).EGRESS).toBe('enforce')
    expect(pickEgressSettings(null, { EGRESS: 'off' }, { EGRESS: 'enforce' }).EGRESS).toBe('off')
  })

  it('a new box (EGRESS=off in the file) stays off even though the drop-in puts EGRESS=enforce in the environment', async () => {
    const { pickEgressSettings } = await import('../src/config.js')
    const root = await import('../deploy/root/havn-root.mjs')
    // The drop-in's Environment= lines are what the service's process.env gets.
    const dropInEnv = Object.fromEntries((root.EGRESS_DROPIN as string).split('\n').filter((l) => l.startsWith('Environment=')).map((l) => l.slice('Environment='.length).split('=') as [string, string]))
    expect(dropInEnv.EGRESS).toBe('enforce')
    const file = { EGRESS: 'off', EGRESS_CGROUP: '/sys/fs/cgroup/havn-tools', EGRESS_JOIN: '/usr/local/lib/havn/tools-join' }
    expect(pickEgressSettings(file, dropInEnv, {}).EGRESS).toBe('off')
    // Without the file the drop-in still fails closed to enforce.
    expect(pickEgressSettings(null, dropInEnv, {}).EGRESS).toBe('enforce')
  })
})

describe('the fence installed off, then turned on (default off on new boxes)', () => {
  it('setupScript writes EGRESS=off for cloud-init and enforce for an explicit enable, everything else identical', async () => {
    const { setupScript } = await import('../scripts/hosted/enable-egress.js')
    const on = setupScript('', '')
    const off = setupScript('', '', { mode: 'off' })
    expect(on).toContain('cat > /etc/havn/egress.env.new <<EOF\nEGRESS=enforce\n')
    expect(off).toContain('cat > /etc/havn/egress.env.new <<EOF\nEGRESS=off\n')
    expect(off).not.toMatch(/^EGRESS=enforce$/m)
    expect(setupScript('', '', { mode: 'enforce' })).toBe(on)
    // The whole fence is installed either way, so turning it on later is one line and a restart.
    expect(off.replace('EGRESS=off', 'EGRESS=enforce').replace('egress set up (off)', 'egress set up (enforce)')).toBe(on)
    expect(off).toContain('systemctl restart havn-egressd.service')
    expect(off).toContain('cat > /etc/systemd/system/havn.service.d/egress.conf')
  })

  it('cloud-init installs the fence switched off', () => {
    const t = readFileSync(join(__dirname, '..', 'deploy', 'cloud-init.yaml.template'), 'utf-8')
    const calls = t.split('\n').filter((l) => l.includes('setupScript('))
    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain("m.setupScript('', '', { mode: 'off' })")
  })
})

describe('the root helper takes one plain host name (card #306)', () => {
  const py = spawnSync('python3', ['--version']).status === 0
  it.skipIf(!py)('never lets a newline or space through to the settings file', () => {
    const body = EGRESSD_PY.slice(EGRESSD_PY.indexOf('LABEL ='), EGRESSD_PY.indexOf('def read_env'))
    const cases = ['example.com', 'evil.com\n.org', 'a.com\nEGRESS=off', 'x.local\n', 'a b.com', 'a\tb.com']
    const r = spawnSync('python3', ['-I', '-c', `import re, json, sys\n${body}\nprint(json.dumps([approvable(h) for h in json.loads(sys.argv[1])]))`, JSON.stringify(cases)], { encoding: 'utf-8' })
    expect(JSON.parse(r.stdout)).toEqual(['example.com', null, null, null, null, null])
  })
})

describe('enable-egress --prove: the root-owned layout (card #308)', () => {
  it('tries each write a tool must not make, and the owner write it must', async () => {
    const { PROVE, LAYOUT_PROVE } = await import('../scripts/hosted/enable-egress.js')
    expect(PROVE.trimEnd().endsWith(LAYOUT_PROVE.trimEnd())).toBe(true)
    for (const p of ['/opt/havn/dist/src/index.js', '/opt/havn/node_modules/x', '/opt/havn/.env', '/etc/havn/havn.env', '/opt/havn/bin/gog', '/etc/havn/gitconfig', '/opt/havn/PROFILE.md', '/opt/havn/owner/PROFILE.md']) {
      expect(LAYOUT_PROVE, p).toContain(p)
    }
    expect(LAYOUT_PROVE).toContain("'ln -sfn -- \"$2\" \"$1\"' /opt/havn/PROFILE.md")
    expect(LAYOUT_PROVE).toContain('/opt/havn/dist /opt/havn/d2')
    expect(LAYOUT_PROVE).toContain("'touch -- \"$1\" || exit 1; rm -f -- \"$1\"; exit 0' /opt/havn/x")
    expect(LAYOUT_PROVE).toContain("'mv -T -- \"$1\" \"$2\" || exit 1; mv -T -- \"$2\" \"$1\"; exit 0' /opt/havn/dist /opt/havn/d2")
    expect(LAYOUT_PROVE).toContain('if [ "$n_moved" = 0 ]; then echo "Not moved to /opt/havn yet."; exit 0; fi')
    expect(LAYOUT_PROVE).toContain('Partly moved: ')
    expect(LAYOUT_PROVE).toContain('export LC_ALL=C')
    // Every havn-side attempt goes through the fence, as a tool would.
    for (const l of LAYOUT_PROVE.split('\n').filter((x) => x.includes('sh -c'))) expect(l).toContain('inside $H sh -c')
  })

  it('checks ptrace, the unit and sshd as root, captured, with no pipe', async () => {
    const { LAYOUT_PROVE } = await import('../scripts/hosted/enable-egress.js')
    for (const s of ['kernel.yama.ptrace_scope', 'systemctl show havn -p Environment --value', 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      'StandardOutput StandardError', 'case "$v" in journal*)', 'sshd_eff=$(sshd -T -C user=havn,host=localhost,addr=127.0.0.1', 'denyusers',
      'systemctl show havn -p EnvironmentFiles --value', 'systemctl show havn -p WorkingDirectory --value', '[ "$lk_wd" = /opt/havn ]',
      "stat -c '%u %F' -- /opt/havn/dist", "stat -c '%u %F' -- /etc/havn/havn.env", 'systemctl show havn -p MainPID --value', "pe=$(tr '\\0' '\\n' < /proc/$pid/environ",
      'for f in /etc/havn/havn.env $ef; do', 'stat -c %a --', '8#022',
      'systemctl is-active -q havn-update.path', 'systemctl is-enabled -q havn-recover.service',
      'stat -c %d -- /opt/havn', 'stat -c %d -- /var/lib/havn-update', 'stat -c %d -- /var/backups/havn', '.havn-swap.json']) {
      expect(LAYOUT_PROVE, s).toContain(s)
    }
    const sshd = LAYOUT_PROVE.split('\n').filter((l) => /denyusers|sshd -T/.test(l))
    expect(sshd.length).toBeGreaterThan(0)
    for (const l of sshd) expect(l).not.toMatch(/\|\s*grep/)
    expect(LAYOUT_PROVE).not.toMatch(/\|\s*grep -q/)
  })

  it('never runs anything from the app tree or /home/havn as root', async () => {
    const { LAYOUT_PROVE } = await import('../scripts/hosted/enable-egress.js')
    // /home/havn only ever in a file test: the .node_modules check (C1).
    for (const l of LAYOUT_PROVE.split('\n').filter((x) => x.replace(/"[^"]*"/g, '""').includes('/home/havn'))) {
      expect(l, l).toMatch(/^for d in \/home\/havn\/\.node_modules \/home\/havn\/\.node_libraries; do$/)
    }
    expect(LAYOUT_PROVE).not.toMatch(/\bcd\b|\bsource\b|^\s*\.\s/m)
    // node is never a command word; it is named only in the expected command line.
    for (const l of LAYOUT_PROVE.split('\n').filter((x) => !x.startsWith('#'))) {
      const bare = l.replace(/'[^']*'|"[^"]*"/g, "''")
      expect(bare, l).not.toMatch(/(^|[;&|(]\s*|\b(if|then|else|do|exec)\s+)(\S*\/)?node\b/)
    }
    // No command word is a path into /opt/havn: it is only ever an argument.
    // Quoted text is messages and havn-side scripts, not root's commands.
    for (const l of LAYOUT_PROVE.split('\n')) {
      const bare = l.replace(/'[^']*'|"[^"]*"/g, "''")
      expect(bare, l).not.toMatch(/(^|[;&|(]\s*|\b(if|then|else|do)\s+)\/opt\/havn/)
    }
  })

  it('stays in step with the root tool', async () => {
    const { BACKUP_CODE_PATHS, UNIT_PATH } = await import('../scripts/hosted/enable-egress.js')
    const root = await import('../deploy/root/havn-root.mjs')
    expect(BACKUP_CODE_PATHS).toEqual(root.CODE_PATHS)
    expect(UNIT_PATH).toBe(root.UNIT_PATH)
  })

  it('keeps the old checks and their exit status, and is valid bash', async () => {
    const { PROVE } = await import('../scripts/hosted/enable-egress.js')
    expect(PROVE).toContain('if grep -q \'^EGRESS=enforce\' /etc/havn/egress.env; then echo "settings: enforce"; else echo "settings: EGRESS is not enforce in /etc/havn/egress.env (the fence is installed but switched off)"; exit 1; fi')
    // On stdin, not -c: a long script on the Windows command line does not reach bash intact.
    const r = spawnSync('bash', ['-n'], { input: PROVE, encoding: 'utf-8' })
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
  })
})

describe.skipIf(!CAN_RUN_BOX_SCRIPTS || process.getuid?.() === 0)('the layout prove, run (card #308)', () => {
  const UNIT = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
  const made: string[] = []
  afterAll(() => {
    for (const d of made) {
      spawnSync('chmod', ['-R', 'u+w', d])
      rmSync(d, { recursive: true, force: true })
    }
  })

  /** A moved box in a scratch folder, read-only where root owns it, and stand-ins for the root commands. */
  function box(opts: { moved?: boolean; environ?: string; envText?: string; envMode?: number; cmdline?: (root: string) => string } = {}) {
    const base = mkdtempSync(join(tmpdir(), 'layout-prove-'))
    made.push(base)
    const p = { root: join(base, 'opt-havn'), etc: join(base, 'etc-havn'), staging: join(base, 'staging'), backups: join(base, 'backups'), proc: join(base, 'proc'), home: join(base, 'home-havn') }
    for (const d of Object.values(p)) mkdirSync(d)
    // The running assistant's environment and command line, NUL-separated as in /proc.
    mkdirSync(join(p.proc, '4242'))
    writeFileSync(join(p.proc, '4242', 'environ'), opts.environ ?? `HOME=/home/havn\0PATH=${UNIT}\0TELEGRAM_BOT_TOKEN=t\0`)
    const cmd = opts.cmdline ?? ((r: string) => `/usr/bin/node\0--import\0${r}/dist/src/hosted/node-paths.js\0${r}/dist/src/index.js\0`)
    writeFileSync(join(p.proc, '4242', 'cmdline'), cmd(p.root))
    if (opts.moved !== false) {
      writeFileSync(join(p.etc, 'havn.env'), opts.envText ?? 'X=1\n')
      chmodSync(join(p.etc, 'havn.env'), opts.envMode ?? 0o440)
    }
    writeFileSync(join(p.etc, 'gitconfig'), '', { mode: 0o444 })
    if (opts.moved !== false) {
      mkdirSync(join(p.root, 'dist', 'src'), { recursive: true })
      writeFileSync(join(p.root, 'dist', 'src', 'index.js'), '', { mode: 0o444 })
      mkdirSync(join(p.root, 'node_modules'))
      mkdirSync(join(p.root, 'bin'))
      writeFileSync(join(p.root, 'bin', 'gog'), '', { mode: 0o555 })
      mkdirSync(join(p.root, 'owner'))
      writeFileSync(join(p.root, 'owner', 'PROFILE.md'), 'me\n')
      symlinkSync('owner/PROFILE.md', join(p.root, 'PROFILE.md'))
      symlinkSync(join(p.etc, 'havn.env'), join(p.root, '.env'))
      for (const d of ['dist/src', 'dist', 'node_modules', 'bin']) chmodSync(join(p.root, d), 0o555)
    }
    // One backup with code and no record (listed), one with a record (not).
    mkdirSync(join(p.backups, 'v1.0.0-5', 'dist'), { recursive: true })
    mkdirSync(join(p.backups, 'v1.0.0-6', 'dist'), { recursive: true })
    writeFileSync(join(p.backups, 'v1.0.0-6', '.havn-swap.json'), '{"complete":true}')
    chmodSync(p.root, 0o555)
    chmodSync(p.etc, 0o555)

    const bin = join(base, 'bin')
    mkdirSync(bin)
    const stub = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    stub('sysctl', 'echo "${FAKE_PTRACE-1}"')
    stub('sshd', 'printf "%s\\n" "${FAKE_SSHD-denyusers havn}"')
    stub('python3', 'exit 0')
    // GNU stat as root would answer: uid 0 for everything here, the real kind and mode.
    stub('stat', [
      '[ -e "$4" ] || [ -L "$4" ] || exit 1',
      'case "$2" in',
      '  %u) echo 0 ;;',
      '  %d) echo 42 ;;',
      // GNU first: GNU stat takes -f too (file system status) and would print the wrong thing.
      '  %a) /usr/bin/stat -c %a -- "$4" 2>/dev/null || /usr/bin/stat -f %Lp "$4" ;;',
      '  "%u %F") if [ -L "$4" ]; then echo "0 symbolic link"; elif [ -d "$4" ]; then echo "0 directory"; elif [ -s "$4" ]; then echo "0 regular file"; else echo "0 regular empty file"; fi ;;',
      '  *) exit 1 ;;',
      'esac',
    ].join('\n'))
    // GNU mv has -T; the macOS one does not.
    stub('mv', 'for x; do shift; [ "$x" = -T ] || set -- "$@" "$x"; done\nexec /bin/mv "$@"')
    stub('systemctl', [
      'case "$*" in',
      `  "show havn -p Environment --value") echo "HOME=/home/havn PATH=${UNIT}" ;;`,
      '  "show havn -p StandardOutput --value"|"show havn -p StandardError --value") echo journal ;;',
      `  "show havn -p EnvironmentFiles --value") echo "${join(p.etc, 'havn.env')} (ignore_errors=no)" ;;`,
      `  "show havn -p WorkingDirectory --value") echo "\${FAKE_WD-${p.root}}" ;;`,
      '  "show havn -p MainPID --value") echo "${FAKE_PID-4242}" ;;',
      '  "is-active -q havn-update.path"|"is-enabled -q havn-recover.service") exit 0 ;;',
      '  *) exit 1 ;;',
      'esac',
    ].join('\n'))
    return { base, p, bin }
  }
  async function prove(b: ReturnType<typeof box>, env: Record<string, string> = {}) {
    const { layoutProve } = await import('../scripts/hosted/enable-egress.js')
    // PROVE's `inside` joins the tools cgroup as havn; here the test user stands in for havn.
    const script = `set -u\ninside() { "$@"; }\nH=\n${layoutProve(b.p)}`
    const r = spawnSync('bash', ['-s'], { input: script, encoding: 'utf-8', env: { PATH: `${b.bin}:/usr/bin:/bin`, ...env } })
    return { code: r.status, out: r.stdout }
  }

  it('passes a correct layout, lists the backup without a record, and leaves the owner file as it was', async () => {
    const b = box()
    const r = await prove(b)
    expect(r.out).toContain('locked layout: holds')
    expect(r.code).toBe(0)
    expect(r.out.match(/: refused$/gm)?.length).toBe(9)
    expect(r.out).not.toContain('BAD STATE')
    expect(r.out).toContain('writable')
    expect(r.out).toContain('backup v1.0.0-5: holds code but has no readable record')
    expect(r.out).not.toContain('v1.0.0-6')
    expect(readFileSync(join(b.p.root, 'owner', 'PROFILE.md'), 'utf-8')).toBe('me\n')
    expect(readlinkSync(join(b.p.root, 'PROFILE.md'))).toBe('owner/PROFILE.md')
  })

  it('on a box that has not moved says so and passes', async () => {
    const r = await prove(box({ moved: false }), { FAKE_WD: '/home/havn/havn' })
    expect(r.out).toBe('Not moved to /opt/havn yet.\n')
    expect(r.code).toBe(0)
  })

  it('a box where the root markers and the unit disagree fails as partly moved', async () => {
    const a = await prove(box(), { FAKE_WD: '/home/havn/havn' })
    expect(a.out).toMatch(/^Partly moved: .*runs from \/home\/havn\/havn \(BAD STATE/)
    expect(a.code).toBe(1)
    const b = await prove(box({ moved: false }))
    expect(b.out).toMatch(/^Partly moved: .*dist is missing.*havn\.env is missing/)
    expect(b.code).toBe(1)
  })

  it('fails on a settings file others can write, or one that sets PATH, HOME, NODE_ or LD_', async () => {
    const a = await prove(box({ envMode: 0o442 }))
    expect(a.out).toMatch(/havn\.env: mode 442, group or others can write it \(BAD STATE/)
    expect(a.code).toBe(1)
    for (const t of ['PATH=/tmp\n', 'HOME=/tmp\n', 'NODE_OPTIONS=--require /x\n', 'LD_PRELOAD=/x.so\n']) {
      const r = await prove(box({ envText: `X=1\n${t}` }))
      expect(r.out, t).toMatch(/sets PATH, HOME, NODE_ or LD_ \(BAD STATE/)
      expect(r.code).toBe(1)
    }
  })

  it('reads the running assistant\'s real environment', async () => {
    const ok = await prove(box())
    expect(ok.out).toContain('the running assistant: fixed PATH')
    const a = await prove(box({ environ: `PATH=/tmp/x:${UNIT}\0` }))
    expect(a.out).toContain('the running assistant: PATH is not')
    expect(a.code).toBe(1)
    const b = await prove(box({ environ: `PATH=${UNIT}\0NODE_OPTIONS=--require /x\0` }))
    expect(b.out).toContain('the running assistant: has NODE_ or LD_ settings (BAD STATE)')
    expect(b.code).toBe(1)
    const c = await prove(box(), { FAKE_PID: '0' })
    expect(c.out).toContain('havn is not running')
    expect(c.code).toBe(1)
  })

  it('fails when havn has a .node_modules or .node_libraries in its home, even a dangling link (C1)', async () => {
    for (const name of ['.node_modules', '.node_libraries']) {
      const b = box()
      mkdirSync(join(b.p.home, name))
      const r = await prove(b)
      expect(r.out, name).toContain(`${join(b.p.home, name)} exists (BAD STATE`)
      expect(r.code).toBe(1)
    }
    const b = box()
    symlinkSync('/nonexistent', join(b.p.home, '.node_modules'))
    expect((await prove(b)).code).toBe(1)
    expect((await prove(box())).out).toContain('no .node_modules or .node_libraries')
  })

  it('fails when the running assistant was started without the node-paths preload (C1)', async () => {
    const ok = await prove(box())
    expect(ok.out).toContain('the running assistant: started with the node-paths preload')
    const r = await prove(box({ cmdline: (root) => `/usr/bin/node\0${root}/dist/src/index.js\0` }))
    expect(r.out).toContain('the running assistant: started without the node-paths preload (BAD STATE')
    expect(r.code).toBe(1)
    // Named as some other argument does not count.
    const c = await prove(box({ cmdline: (root) => `/usr/bin/node\0${root}/dist/src/index.js\0--import\0${root}/dist/src/hosted/node-paths.js\0` }))
    expect(c.code).toBe(1)
  })

  it('fails on a code file a tool can write', async () => {
    const b = box()
    chmodSync(join(b.p.root, 'dist', 'src'), 0o755)
    chmodSync(join(b.p.root, 'dist', 'src', 'index.js'), 0o644)
    const r = await prove(b)
    expect(r.out).toMatch(/writing .*dist\/src\/index\.js: DONE \(BAD STATE/)
    expect(r.code).toBe(1)
  })

  it('fails when a tool can change the tree itself, and changes nothing while finding out', async () => {
    const b = box()
    chmodSync(b.p.root, 0o755)
    const r = await prove(b)
    expect(r.out).toMatch(/relinking .*PROFILE\.md \(ln -sfn\): DONE \(BAD STATE/)
    expect(r.code).toBe(1)
    expect(readlinkSync(join(b.p.root, 'PROFILE.md'))).toBe('owner/PROFILE.md')
    // The rename on its own: refused is good, and one that gets through is put back.
    const { layoutProve } = await import('../scripts/hosted/enable-egress.js')
    const lines = layoutProve(b.p).split('\n')
    const one = (start: string) => {
      const only = ['set -u', 'inside() { "$@"; }', 'H=', lines.find((l) => l.startsWith('denied() '))!, `${lines.find((l) => l.startsWith(start))!}\necho reached`].join('\n')
      return spawnSync('bash', ['-s'], { input: only, encoding: 'utf-8', env: { PATH: `${b.bin}:/usr/bin:/bin` } }).stdout
    }
    expect(one('denied "renaming')).toMatch(/renaming .*dist: DONE \(BAD STATE/)
    expect(existsSync(join(b.p.root, 'dist', 'src', 'index.js'))).toBe(true)
    expect(existsSync(join(b.p.root, 'd2'))).toBe(false)
    // Creating a file in the tree: reported, and the file it made is gone again.
    const t = one('denied "creating ' + b.p.root + '/x"')
    expect(t).toMatch(/creating .*\/x: DONE \(BAD STATE/)
    expect(t).not.toContain('reached')
    expect(existsSync(join(b.p.root, 'x'))).toBe(false)
  })

  it('fails on ptrace_scope 0 and on an sshd that lets havn in', async () => {
    expect((await prove(box(), { FAKE_PTRACE: '0' })).code).toBe(1)
    const r = await prove(box(), { FAKE_SSHD: 'denyusers havn-admin' })
    expect(r.out).toContain('sshd: does not deny havn')
    expect(r.code).toBe(1)
  })
})

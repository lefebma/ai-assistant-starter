import { it, expect } from 'vitest'
import { requiredWitness } from '../scripts/hosted/new-witness.js'
import {
  readFileSync,
  mkdtempSync,
  writeFileSync,
  existsSync,
  rmSync,
  statSync,
  mkdirSync,
  realpathSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const box = 'havn-alpha'
const host = '192.0.2.1'
const env = { HAVN_WITNESS_URL: 'https://witness.invalid', HAVN_WITNESS_ADMIN_TOKEN: 'test-on-operator-only' }
const token = box + '.' + 'f'.repeat(64)
const timestamp = new Date().toISOString()
const row = {
  box,
  head: { seq: 0, hash: '0'.repeat(64) },
  lastFullCheckAt: timestamp,
  lastCheck: { at: timestamp, ok: true, problems: [] },
  problems: [],
  conflicts: 0,
}
function setup(
  opts: { registered?: boolean; stale?: boolean; wrong?: boolean; fail?: string; partial?: boolean } = {}
) {
  const steps: string[] = [],
    writes: string[] = []
  let registered = !!opts.registered,
    done = false
  const fetcher: typeof fetch = async (input, init) => {
    expect(init?.redirect).toBe('error')
    expect(init?.headers).toEqual({ authorization: 'Bearer ' + env.HAVN_WITNESS_ADMIN_TOKEN })
    if (init?.method === 'POST') {
      writes.push(String(input))
      registered = true
      return Response.json({ token: opts.wrong ? 'havn-beta.' + 'a'.repeat(64) : token })
    }
    const valid = done || opts.stale
    return Response.json({
      boxes: registered
        ? [
            {
              ...row,
              lastCheck: valid ? row.lastCheck : null,
              lastFullCheckAt: valid && !opts.partial ? timestamp : null,
            },
          ]
        : [],
    })
  }
  const service = requiredWitness(env, fetcher, (ip, id, step, input) => {
    expect([ip, id]).toEqual([host, box])
    steps.push(step)
    if (step === 'stage') {
      expect(input).toBe('AUDIT_WITNESS_URL=' + env.HAVN_WITNESS_URL + '\nAUDIT_WITNESS_TOKEN=' + token + '\n')
      expect(input).not.toContain(env.HAVN_WITNESS_ADMIN_TOKEN)
    } else expect(input).toBeUndefined()
    if (step === 'verify') done = true
    return step !== opts.fail
  })
  return { steps, writes, service }
}
it('preflights read-only and seals only after a new clean full check', async () => {
  const { steps, writes, service } = setup()
  await service.preflight(box)
  expect(writes).toHaveLength(0)
  await service.enroll(box, host)
  expect(writes).toEqual([env.HAVN_WITNESS_URL + '/v1/admin/boxes/' + box + '/token'])
  expect(steps).toEqual(['probe', 'stage', 'verify', 'seal'])
})
it('refuses missing configuration, wrong credentials, old checks, partial checks and failed SSH', async () => {
  await expect(requiredWitness({}).preflight(box)).rejects.toThrow(/HAVN_WITNESS/)
  for (const opts of [
    { wrong: true },
    { stale: true },
    { partial: true },
    { fail: 'probe' },
    { fail: 'stage' },
    { fail: 'verify' },
    { registered: true },
  ]) {
    const { service, steps, writes } = setup(opts)
    await expect(service.enroll(box, host)).rejects.toThrow()
    expect(steps).not.toContain('seal')
    if (opts.fail === 'probe' || opts.registered) expect(writes).toEqual([])
    if (opts.wrong) expect(steps).not.toContain('stage')
  }
})
it('can resume verification without rotating a registered token', async () => {
  const { service, steps, writes } = setup({ registered: true })
  await service.verify(box, host)
  expect(steps).toEqual(['verify', 'seal'])
  expect(writes).toEqual([])
})

const template = readFileSync(resolve(__dirname, '../deploy/cloud-init.yaml.template'), 'utf8')
it('gates the setup page, applies settings after import and checks every service start offline', () => {
  expect(template).toContain('havn-setup.service.d/90-witness.conf')
  expect(template).toContain('havn-setup-done.service.d/90-witness.conf')
  expect(template).toContain('havn.service.d/90-witness.conf')
  expect(template).not.toContain('HAVN_WITNESS_ADMIN_TOKEN')
})
it.skipIf(process.platform === 'win32')(
  'runs the rendered bootstrap on a local empty box through a lost response, retry, setup and restart',
  () => {
    const d = realpathSync(mkdtempSync(join(tmpdir(), 'new-witness-')))
    try {
      const audit = join(d, 'audit')
      mkdirSync(audit)
      writeFileSync(join(audit, 'audit.jsonl'), '')
      writeFileSync(join(d, 'provisioned'), '')
      const staged = join(d, 'witness.pending'),
        settings = join(d, 'havn.env')
      const script = template
        .split('  - path: /usr/local/lib/havn/witness-bootstrap\n')[1]
        .split('    content: |\n')[1]
        .split('\nruncmd:')[0]
        .replace(/^      /gm, '')
        .replaceAll('{{HOST_NAME}}', box)
        .replaceAll('/etc/havn', d)
        .replaceAll('/var/lib/havn-audit', audit)
        .replaceAll('/var/lib/havn', d)
        .replace('$(id -u)', '0')
        .replace('$(hostname -s)', box)
        .replace('lsattr -d "$audit"', 'echo "----a---- audit"')
        .replace('cd /opt/havn', 'cd ' + JSON.stringify(resolve(__dirname, '..')))
        .replace(
          /runuser -u havn -- .*? --input-type=module/,
          JSON.stringify(process.execPath) + ' --import tsx --import ' + d + '/fake.mjs --input-type=module'
        )
        .replaceAll('./dist/src/', './src/')
        .replaceAll('.js"', '.ts"')
        .replace('/usr/bin/node /usr/local/lib/havn/havn-root.mjs env-set', 'cat >> "$settings"')
      writeFileSync(join(d, 'bootstrap'), script)
      writeFileSync(
        join(d, 'fake.mjs'),
        [
          'globalThis.fetch=async(url,init)=>{',
          'if(!url.startsWith("https://witness.invalid/v1/")||init.redirect!=="error"||init.headers.authorization!=="Bearer ' +
            token +
            '")throw Error("bad request")',
          'if(url.endsWith("/head"))return Response.json({head:{seq:0,hash:"0".repeat(64)}})',
          'if(!url.endsWith("/check")||JSON.parse(init.body).full!==true)throw Error("full check required")',
          'return Response.json({ok:true},{status:process.env.FAIL?"503":200})}',
        ].join('\n')
      )
      const run = (step: string, input = '', extra = {}) => {
        const r = spawnSync('/bin/bash', [join(d, 'bootstrap'), step, box], {
          input,
          encoding: 'utf8',
          env: { HOME: d, ...extra },
        })
        expect(r.stdout + r.stderr).not.toContain(token)
        return r.status
      }
      const lines = 'AUDIT_WITNESS_URL=' + env.HAVN_WITNESS_URL + '\nAUDIT_WITNESS_TOKEN=' + token + '\n'
      expect(run('check')).not.toBe(0)
      expect(run('probe')).toBe(0)
      expect(run('stage', lines)).toBe(0)
      expect(run('stage', lines)).not.toBe(0)
      expect(statSync(staged).mode & 0o777).toBe(0o600)
      expect(run('verify', '', { FAIL: '1' })).not.toBe(0)
      expect(run('verify')).toBe(0)
      expect(run('seal')).toBe(0)
      expect(existsSync(settings)).toBe(false)
      writeFileSync(settings, 'TIMEZONE=UTC\n')
      expect(run('apply')).toBe(0)
      expect(readFileSync(settings, 'utf8')).toBe('TIMEZONE=UTC\n' + lines)
      expect(existsSync(staged)).toBe(false)
      expect(run('check', '', { AUDIT_WITNESS_URL: env.HAVN_WITNESS_URL, AUDIT_WITNESS_TOKEN: token })).toBe(0)
      expect(run('check')).not.toBe(0)
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  },
  15000
)

/**
 * split-admin gives havn-admin (full sudo) the operator's own key, never a
 * copy of havn's authorized_keys: anything running as havn could have added
 * a key there first, and copying it would hand that key root.
 */
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { splitAdmin, stage1, type Ssh } from '../scripts/hosted/split-admin.js'

const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleExampleExampleExampleExampleEx0 op@laptop'

describe('split-admin stage 1', () => {
  it('never reads havn\'s ssh keys, or anything under /home/havn/', () => {
    const s = stage1(KEY)
    expect(s).not.toContain('/home/havn/.ssh')
    expect(s).not.toMatch(/\/home\/havn\//)
    expect(spawnSync('bash', ['-n', '-c', s]).status).toBe(0)
  })

  it('installs exactly the operator key it was given, root-side', () => {
    const s = stage1(`  ${KEY}\n`)
    const b64 = /printf %s '([A-Za-z0-9+/=]+)' \| base64 -d > "\$key"/.exec(s)![1]
    expect(Buffer.from(b64, 'base64').toString('utf-8')).toBe(`${KEY}\n`)
    expect(s).toContain('install -m 0600 -o havn-admin -g havn-admin "$key" /home/havn-admin/.ssh/authorized_keys')
    // The key itself never reaches the shell as text.
    expect(s).not.toContain('op@laptop')
  })

  it('refuses anything that is not one public key line', () => {
    for (const bad of ['', 'not a key', `${KEY}\n${KEY}`, '-----BEGIN OPENSSH PRIVATE KEY-----', "ssh-ed25519 AAAA' ; rm -rf / #"]) {
      expect(() => stage1(bad), JSON.stringify(bad)).toThrow()
    }
  })
})

describe('split-admin reads the key back through havn-admin', () => {
  /** havn's sudo (stage 1 runs only with it) and what havn-admin's authorized_keys holds. */
  function fake(havnSudo: boolean, adminKeys: string) {
    const calls: string[] = []
    let narrowed = false
    const ssh: Ssh = (user, _host, command, stdin) => {
      calls.push(`${user}: ${command}${stdin === undefined ? '' : ' <script>'}`)
      if (user === 'havn' && command === 'sudo -n true') return { ok: havnSudo && !narrowed, out: '' }
      if (user === 'havn-admin' && command === 'cat ~/.ssh/authorized_keys') return { ok: true, out: adminKeys }
      if (user === 'havn-admin' && command === 'sudo -n bash -s') narrowed = true
      return { ok: true, out: '' }
    }
    const logs: string[] = []
    const errors: string[] = []
    return { ssh, calls, logs, errors, io: { log: (m: string) => { logs.push(m) }, error: (m: string) => { errors.push(m) }, write: () => {} } }
  }

  it('verifies the installed key byte for byte', () => {
    const f = fake(true, `${KEY}\n`)
    expect(splitAdmin('box', KEY, f.ssh, f.io)).toBe(0)
    expect(f.logs).toContain('havn-admin key verified.')
    expect(f.calls).toContain('havn: sudo -n bash -s <script>')
  })

  it('a re-run that skips stage 1 still verifies', () => {
    const f = fake(false, `${KEY}\n`)
    expect(splitAdmin('box', KEY, f.ssh, f.io)).toBe(0)
    expect(f.calls).not.toContain('havn: sudo -n bash -s <script>')
    expect(f.logs).toContain('havn-admin key verified.')
  })

  it('stops before narrowing havn\'s sudo when the keys are anything else', () => {
    for (const other of [`${KEY}\nssh-ed25519 AAAAplanted planted\n`, KEY, `${KEY} \n`, '']) {
      const f = fake(false, other)
      expect(splitAdmin('box', KEY, f.ssh, f.io), JSON.stringify(other)).toBe(1)
      expect(f.errors.join('\n')).toMatch(/not exactly the key you gave/)
      expect(f.calls.filter((c) => c === 'havn-admin: sudo -n bash -s <script>')).toEqual([])
    }
  })
})

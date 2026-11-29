/**
 * split-admin gives havn-admin (full sudo) the operator's own key, never a
 * copy of havn's authorized_keys: anything running as havn could have added
 * a key there first, and copying it would hand that key root.
 */
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { stage1 } from '../scripts/hosted/split-admin.js'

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

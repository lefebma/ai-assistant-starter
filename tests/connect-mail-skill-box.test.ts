/** The running box's own wiring: a real vault and the real flow, with only Microsoft faked. */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ root: '', reloads: 0 }))
vi.mock('../src/env.js', async (orig) => {
  const real = await orig<typeof import('../src/env.js')>()
  return { ...real, get PROJECT_ROOT() { return h.root || real.PROJECT_ROOT } }
})
vi.mock('../src/skills/index.js', async (orig) => ({
  ...(await orig<typeof import('../src/skills/index.js')>()),
  reloadKeepingSwitches: () => { h.reloads++; return [] },
}))

import { getConnectFlow, repairConnectedMailSkills, resetConnectFlowForTests } from '../src/connect/instance.js'
import { signHandoff } from '../src/connect/relay.js'
import { clearTokens, saveTokens } from '../src/ms/store.js'
import { defaultVault } from '../src/vault/index.js'

const KEY = 'box-handoff-key-for-tests-0123456789abcdef'
const tokens = { accessToken: 'AT-for-tests', refreshToken: 'RT-for-tests', expiresAt: Math.floor(Date.now() / 1000) + 3600 }
let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mail-skill-box-'))
  h.root = join(dir, 'box'); h.reloads = 0
  mkdirSync(join(h.root, 'skills'), { recursive: true })
  cpSync(resolve(import.meta.dirname, '..', 'templates', 'skills'), join(h.root, 'templates', 'skills'), { recursive: true })
  vi.stubEnv('AGENT_VAULT_DIR', join(dir, 'vault'))
  defaultVault().set('CONNECT_RELAY_URL', 'https://connect.gethavn.ai')
  defaultVault().set('CONNECT_BOX_ID', 'box-1')
  defaultVault().set('CONNECT_HANDOFF_KEY', KEY)
  resetConnectFlowForTests()
})
afterEach(() => {
  resetConnectFlowForTests()
  vi.unstubAllEnvs(); vi.unstubAllGlobals()
  h.root = ''
  rmSync(dir, { recursive: true, force: true })
})

const microsoftSays = (me: object) => vi.stubGlobal('fetch', async () => new Response(JSON.stringify(me), { status: 200, headers: { 'content-type': 'application/json' } }))
const skill = (id: string) => readFileSync(join(h.root, 'skills', id, 'SKILL.md'), 'utf-8')

describe('the running box', () => {
  it('installs on sign-in, and removes again with the mailbox', async () => {
    const f = getConnectFlow()!
    const nonce = new URL(f.startLink('c', 'outlook')).searchParams.get('nonce')!
    const raw = JSON.stringify({ nonce, provider: 'outlook', ts: Date.now(), account: 'mary@contoso.com', accessToken: 'AT', refreshToken: 'RT', expiresAt: Date.now() })
    expect(await f.acceptHandoff(raw, signHandoff(KEY, raw))).toMatchObject({ status: 200, message: 'Connected mary@contoso.com, mail and calendar working.' })
    expect(skill('outlook')).toContain('mary@contoso.com')
    expect(h.reloads).toBe(1)
    await f.handleCommandAsync('c', '/connect remove outlook')
    expect(existsSync(join(h.root, 'skills', 'outlook'))).toBe(false)
    expect(h.reloads).toBe(2)
  })

  it('repairs with the address Microsoft gives, when the tokens are stored under it', async () => {
    saveTokens('mary@contoso.com', tokens)
    microsoftSays({ mail: 'Mary@contoso.com', userPrincipalName: 'mlee@contoso.onmicrosoft.com' })
    await repairConnectedMailSkills()
    expect(skill('outlook')).toContain('--account Mary@contoso.com')
    expect(h.reloads).toBe(1)
  })

  it('uses the sign-in name when the mail address is another one', async () => {
    saveTokens('mlee@contoso.onmicrosoft.com', tokens)
    microsoftSays({ mail: 'mary@contoso.com', userPrincipalName: 'mlee@contoso.onmicrosoft.com' })
    await repairConnectedMailSkills()
    expect(skill('outlook')).toContain('--account mlee@contoso.onmicrosoft.com')
    expect(skill('outlook')).not.toContain('mary@contoso.com')
  })

  it('uses the stored label when neither matches, or Microsoft cannot be reached', async () => {
    saveTokens('alias@contoso.com', tokens)
    vi.stubGlobal('fetch', async () => { throw new Error('offline') })
    await repairConnectedMailSkills()
    expect(skill('outlook')).toContain('--account ALIAS_CONTOSO_COM')
  })
  it('does not install for a mailbox removed while Microsoft was being asked', async () => {
    saveTokens('mary@contoso.com', tokens)
    vi.stubGlobal('fetch', async () => { clearTokens('mary@contoso.com'); throw new Error('offline') })
    await repairConnectedMailSkills()
    expect(existsSync(join(h.root, 'skills', 'outlook'))).toBe(false)
  })
})

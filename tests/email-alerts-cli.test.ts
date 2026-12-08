/**
 * The email-alerts CLI's stdout is relayed to the owner word for word, so it
 * must carry only the reply. Logs go to stderr.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { cpSync, mkdirSync, mkdtempSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const originalCwd = process.cwd()

afterEach(() => {
  process.chdir(originalCwd)
})

function runCli(args: string[], env: Record<string, string>): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((done) => {
    execFile(
      // Run tsx's own entry through this Node: the .bin shim is tsx.cmd on Windows.
      process.execPath,
      [resolve(REPO, 'node_modules', 'tsx', 'dist', 'cli.mjs'), resolve(REPO, 'scripts', 'email-alerts.ts'), ...args],
      { cwd: REPO, env: { ...process.env, ...env }, timeout: 60_000 },
      (err, stdout, stderr) => done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout, stderr })
    )
  })
}

describe('email-alerts CLI', () => {
  it('prints only the reply on stdout, with log lines on stderr', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'havn-email-alerts-cli-'))
    const env = {
      AGENT_STORE_DIR: join(tmp, 'store'),
      AGENT_VAULT_DIR: join(tmp, 'vault'),
      GOG_BIN: join(tmp, 'no-gog'),
      LOG_LEVEL: 'info',
    }
    const res = await runCli(['status'], env)
    expect(res.code).toBe(0)
    expect(res.stdout).toBe(
      [
        'Email alerts are off.',
        'Quiet hours: 22:00 to 07:00.',
        'VIPs: 0. Muted: 0.',
        'Last 7 days: 0 alerts, 0 marked useful, 0 not urgent',
        'No Gmail or Outlook mailbox is connected.',
        '',
      ].join('\n')
    )
    // The CLI logs one counts-free line per run, so a log line is known to exist.
    expect(res.stderr).toContain('email-alerts control')
  }, 60_000)
})

describe('email-alerts CLI agent token', () => {
  it('fills a missing subscription token from the vault or .env, and nothing else', async () => {
    const { loadAgentToken } = await import('../src/email-alerts/cli.js')
    const asked: string[] = []
    const lookup = (name: string) => (asked.push(name), 'tok-from-env-file')
    const env: NodeJS.ProcessEnv = {}
    loadAgentToken(env, lookup)
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('tok-from-env-file')
    expect(asked).toEqual(['CLAUDE_CODE_OAUTH_TOKEN'])
  })

  it('keeps a token already in the environment and leaves it unset when none is stored', async () => {
    const { loadAgentToken } = await import('../src/email-alerts/cli.js')
    const set: NodeJS.ProcessEnv = { CLAUDE_CODE_OAUTH_TOKEN: 'already' }
    loadAgentToken(set, () => 'other')
    expect(set.CLAUDE_CODE_OAUTH_TOKEN).toBe('already')
    const blank: NodeJS.ProcessEnv = { CLAUDE_CODE_OAUTH_TOKEN: '  ' }
    loadAgentToken(blank, () => 'from-file')
    expect(blank.CLAUDE_CODE_OAUTH_TOKEN).toBe('from-file')
    const none: NodeJS.ProcessEnv = {}
    loadAgentToken(none, () => undefined)
    expect('CLAUDE_CODE_OAUTH_TOKEN' in none).toBe(false)
  })
})

describe('email-alerts skill triggers', () => {
  it('match the owner phrasings through the loader', async () => {
    const root = mkdtempSync(join(tmpdir(), 'havn-email-alerts-skill-'))
    mkdirSync(join(root, 'skills'), { recursive: true })
    cpSync(resolve(REPO, 'templates', 'skills', 'email-alerts'), join(root, 'skills', 'email-alerts'), { recursive: true })
    process.chdir(root)
    vi.resetModules()
    const loader = await import('../src/skills/loader.js')
    loader.loadSkills()
    for (const msg of [
      'always tell me when jane@acme.com writes',
      'stop alerting me about acme.com',
      'turn on email alerts',
      'pause my email alerts for an hour',
      'email alert status',
    ]) {
      expect(loader.matchSkills(msg).map((s) => s.manifest.id), msg).toContain('email-alerts')
    }
  })
})

describe('useInheritedGogShim (#294)', () => {
  it('uses the service wrapper only when the shell handed over the relay tokens', async () => {
    const { useInheritedGogShim } = await import('../src/email-alerts/cli.js')
    const { resolveGogBin, setGogShim } = await import('../src/infra/gog-bin.js')
    const { join: j } = await import('node:path')
    const store = j('store')
    const wrapper = j(store, 'connect-bin', 'gog')
    const exists = (p: string) => p === wrapper || p === '/real/gog'
    try {
      expect(useInheritedGogShim({ GOG_BIN: '/real/gog' }, { locked: false, exists, storeDir: store })).toBe(false)
      expect(resolveGogBin({ GOG_BIN: '/real/gog' })).toBe('/real/gog')
      const env = { GOG_BIN: '/real/gog', GOG_RELAY_TOKENS: '{"r@gmail.com":"x"}' }
      expect(useInheritedGogShim(env, { locked: false, exists, storeDir: store })).toBe(true)
      expect(resolveGogBin(env)).toBe(wrapper)
      setGogShim(undefined)
      expect(useInheritedGogShim(env, { locked: false, exists: () => false, storeDir: store })).toBe(false)
    } finally {
      setGogShim(undefined)
    }
  })

  it('on the locked layout it needs the real gog to exist too, not just the wrapper', async () => {
    const { useInheritedGogShim } = await import('../src/email-alerts/cli.js')
    const { LOCKED_GOG } = await import('../src/hosted/layout.js')
    const { setGogShim } = await import('../src/infra/gog-bin.js')
    const env = { GOG_RELAY_TOKENS: '{"r@gmail.com":"x"}', HAVN_GOG_REAL: '/missing/gog' }
    try {
      // Wrapper present, real gog absent: the shim would call a binary that is not there.
      expect(useInheritedGogShim(env, { locked: true, exists: (p) => p === LOCKED_GOG })).toBe(false)
      expect(useInheritedGogShim(env, { locked: true, exists: (p) => p === LOCKED_GOG || p === '/missing/gog' })).toBe(true)
    } finally {
      setGogShim(undefined)
    }
  })
  it('discovery blames a stale token only when the wrapper is actually in use (#294)', async () => {
    const { relayDiscoveryDeps } = await import('../src/email-alerts/cli.js')
    const { relayAccountsFromVault } = await import('../src/email-alerts/sources.js')
    // Tokens in the environment but the shim refused (no wrapper or no real gog): not a stale token.
    expect(relayDiscoveryDeps(false).tokensInherited).toBe(false)
    expect(relayDiscoveryDeps(true).tokensInherited).toBe(true)
    expect(relayDiscoveryDeps(true).relayAccounts).toBe(relayAccountsFromVault)
  })
})

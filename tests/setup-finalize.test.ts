import { describe, it, expect } from 'vitest'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { SETUP_ENV_FILE, setupEnvExists, writeConfiguration } from '../src/setup/finalize.js'
import type { Answers } from '../src/setup/plan.js'

const answers: Answers = {
  ownerName: 'Sam',
  assistantName: 'Atlas',
  timezone: 'America/Toronto',
  city: 'Toronto',
  platform: 'Telegram',
  engine: 'subscription',
  personalityVibe: 'direct',
  ownerBio: 'consultant',
  emailProvider: 'Skip',
  emailAddress: '',
  gmailAddress: '',
  gmailAddress2: '',
  outlookAddress: '',
  outlookAddress2: '',
  emailSignature: '',
  latitude: '43.65',
  longitude: '-79.38',
  tempUnit: 'celsius',
  monthlyAudit: false,
  skills: { webResearch: false, apollo: false, antilibrary: false, notion: false, kanbanzone: false, wordpress: false },
  keys: {},
  projectPath: '/tmp/x',
}

function withProject(fn: (root: string, home: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'setup-final-'))
  const home = mkdtempSync(join(tmpdir(), 'setup-final-home-'))
  try {
    const repo = resolve(__dirname, '..')
    for (const dir of ['templates', 'skills']) {
      if (existsSync(join(repo, dir))) cpSync(join(repo, dir), join(root, dir), { recursive: true })
    }
    fn(root, home)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
}

describe('writeConfiguration env location', () => {
  it('locked: writes store/setup-env (0600) and no .env', () => {
    withProject((root, home) => {
      const r = writeConfiguration(answers, {}, root, home, { locked: true })
      expect(r.envWritten).toBe(true)
      expect(SETUP_ENV_FILE).toBe('store/setup-env')
      const p = join(root, 'store', 'setup-env')
      expect(readFileSync(p, 'utf8')).toContain('TIMEZONE=')
      // Windows has no POSIX modes; the locked layout is the Linux box only.
      if (process.platform !== 'win32') expect(statSync(p).mode & 0o777).toBe(0o600)
      expect(existsSync(join(root, '.env'))).toBe(false)
      expect(readdirSync(join(root, 'store')).filter((f) => f.includes('.tmp'))).toEqual([])
    })
  })

  it('locked: leaves an existing imported .env or setup-env alone', () => {
    withProject((root, home) => {
      writeFileSync(join(root, '.env'), 'KEEP=1\n')
      const r = writeConfiguration(answers, {}, root, home, { locked: true })
      expect(r.envWritten).toBe(false)
      expect(existsSync(join(root, 'store', 'setup-env'))).toBe(false)
    })
    withProject((root, home) => {
      mkdirSync(join(root, 'store'))
      writeFileSync(join(root, 'store', 'setup-env'), 'KEEP=1\n')
      const r = writeConfiguration(answers, {}, root, home, { locked: true })
      expect(r.envWritten).toBe(false)
      expect(readFileSync(join(root, 'store', 'setup-env'), 'utf8')).toBe('KEEP=1\n')
    })
  })

  it('unlocked: writes .env as before', () => {
    withProject((root, home) => {
      const r = writeConfiguration(answers, {}, root, home, { locked: false })
      expect(r.envWritten).toBe(true)
      expect(readFileSync(join(root, '.env'), 'utf8')).toContain('TIMEZONE=')
      expect(existsSync(join(root, 'store', 'setup-env'))).toBe(false)
    })
  })
})

describe('setupEnvExists', () => {
  it('counts store/setup-env only when locked', () => {
    withProject((root) => {
      mkdirSync(join(root, 'store'))
      writeFileSync(join(root, 'store', 'setup-env'), 'X=1\n')
      expect(setupEnvExists(root, true)).toBe(true)
      expect(setupEnvExists(root, false)).toBe(false)
      writeFileSync(join(root, '.env'), 'X=1\n')
      expect(setupEnvExists(root, false)).toBe(true)
    })
  })
})

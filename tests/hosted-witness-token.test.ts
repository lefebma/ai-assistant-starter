/**
 * `npm run witness-token`: the env write goes through the root tool on a box
 * that has moved to /opt/havn (card #308), and as havn into ~/havn/.env on
 * one that has not. ssh and fetch are faked; the box-side scripts are run
 * for real against a scratch folder where bash is available.
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { IS_MOVED, movedEnvScript, witnessToken, writeEnvScript, type WitnessDeps } from '../scripts/hosted/witness-token.js'
import { ROOT_TOOL } from '../src/deploy/setup-edge.js'
import { CAN_RUN_BOX_SCRIPTS, fakeBox } from './box-script-fixture.js'
import { spawnSync } from 'node:child_process'

const URL = 'https://havn-audit.example.workers.dev'
const TOKEN = 'wt_0123456789abcdef'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('the moved-box script', () => {
  it('pipes both settings to `havn-root.mjs env-set` and never names a havn-owned path', () => {
    const s = movedEnvScript(URL, TOKEN)
    expect(s).toContain(`| /usr/bin/node ${ROOT_TOOL} env-set`)
    expect(s).not.toContain(TOKEN)
    expect(s).not.toContain('/home/havn')
    expect(s).not.toContain('$HOME')
    expect(s).not.toMatch(/\.env\b/)
    expect(spawnSync('bash', ['-n', '-c', s]).status).toBe(0)
  })

  it.skipIf(!CAN_RUN_BOX_SCRIPTS)('delivers exactly the two lines on stdin', () => {
    const d = mkdtempSync(join(tmpdir(), 'witness-'))
    dirs.push(d)
    const got = join(d, 'stdin.txt')
    const tool = join(d, 'fake-root-tool.cjs')
    writeFileSync(tool, `const fs=require('node:fs');if(process.argv[2]!=='env-set')process.exit(9);fs.writeFileSync(${JSON.stringify(got)}, fs.readFileSync(0))\n`)
    chmodSync(tool, 0o755)
    const r = spawnSync('bash', ['-s'], { input: movedEnvScript(URL, TOKEN, tool, process.execPath), encoding: 'utf-8' })
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(readFileSync(got, 'utf-8')).toBe(`AUDIT_WITNESS_URL=${URL}\nAUDIT_WITNESS_TOKEN=${TOKEN}\n`)
  })
})

describe('the unmoved-box script (as today)', () => {
  it.skipIf(!CAN_RUN_BOX_SCRIPTS)('replaces the two lines in ~/havn/.env as havn and keeps the rest', () => {
    const box = fakeBox()
    try {
      writeFileSync(join(box.dir, '.env'), 'TELEGRAM_BOT_TOKEN=1:a\nAUDIT_WITNESS_TOKEN=old\n')
      const r = box.run(writeEnvScript(URL, TOKEN))
      expect(r.code).toBe(0)
      expect(box.env()).toBe(`TELEGRAM_BOT_TOKEN=1:a\nAUDIT_WITNESS_URL=${URL}\nAUDIT_WITNESS_TOKEN=${TOKEN}\n`)
    } finally {
      box.cleanup()
    }
  })
})

function deps(moved: number) {
  const calls: Array<{ kind: string; user?: string; command?: string; stdin?: string }> = []
  const d: WitnessDeps = {
    fetch: (async () => new Response(JSON.stringify({ token: TOKEN }), { status: 200 })) as unknown as typeof fetch,
    ssh: (user, _host, command, stdin) => {
      calls.push({ kind: 'ssh', user, command, stdin })
      return { code: command === IS_MOVED ? moved : 0 }
    },
    runAsHavn: (_host, script) => {
      calls.push({ kind: 'havn', stdin: script })
      return { code: 0 }
    },
    log: () => {},
    error: () => {},
  }
  return { d, calls }
}

const ENV = { HAVN_WITNESS_URL: URL, HAVN_WITNESS_ADMIN_TOKEN: 'admin' }

describe('witnessToken', () => {
  it('asks the box (as root, no follow) whether ~/havn is the link to /opt/havn', () => {
    expect(IS_MOVED).toBe('sudo -n test -L /home/havn/havn')
  })

  it('a moved box gets the write through havn-admin sudo and the root tool', async () => {
    const { d, calls } = deps(0)
    expect(await witnessToken(['havn-x', 'box'], ENV, d)).toBe(0)
    expect(calls.map((c) => c.kind)).toEqual(['ssh', 'ssh'])
    expect(calls[1]).toEqual({ kind: 'ssh', user: 'havn-admin', command: 'sudo -n bash -s', stdin: movedEnvScript(URL, TOKEN) })
  })

  it('a box that has not moved gets today\'s write as havn', async () => {
    const { d, calls } = deps(1)
    expect(await witnessToken(['havn-x', 'box'], ENV, d)).toBe(0)
    expect(calls.map((c) => c.kind)).toEqual(['ssh', 'havn'])
    expect(calls[1].stdin).toBe(writeEnvScript(URL, TOKEN))
  })

  it('a box it cannot reach is not written, before any token is issued', async () => {
    const { d, calls } = deps(255)
    let fetched = false
    d.fetch = (async () => { fetched = true; return new Response('{}') }) as unknown as typeof fetch
    expect(await witnessToken(['havn-x', 'box'], ENV, d)).toBe(1)
    expect(fetched).toBe(false)
    expect(calls.map((c) => c.kind)).toEqual(['ssh'])
  })
})

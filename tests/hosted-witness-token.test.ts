/**
 * `npm run witness-token`: the env write goes through the root tool on a box
 * that has moved to /opt/havn (card #308), and as havn into ~/havn/.env on
 * one that has not. ssh and fetch are faked; the box-side scripts are run
 * for real against a scratch folder where bash is available.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { movedEnvScript, witnessToken, writeEnvScript, type WitnessDeps } from '../scripts/hosted/witness-token.js'
import { checkSetting, LAYOUT_PROBE } from '../scripts/hosted/box-ssh.js'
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

/** The box answers the layout probe with `answer` (or fails with `code`). */
function deps(answer: 'locked' | 'old' | null, code = 0) {
  const calls: Array<{ kind: string; user?: string; command?: string; stdin?: string }> = []
  const d: WitnessDeps = {
    fetch: (async () => new Response(JSON.stringify({ token: TOKEN }), { status: 200 })) as unknown as typeof fetch,
    ssh: (user, _host, command, stdin) => {
      calls.push({ kind: 'ssh', user, command, stdin })
      if (stdin === LAYOUT_PROBE) return answer === null ? { code, out: '' } : { code: 0, out: `${answer}\n` }
      return { code: 0, out: '' }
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
  it('asks the box as root, from root-owned state only', async () => {
    const { d, calls } = deps('old')
    await witnessToken(['havn-x', 'box'], ENV, d)
    expect(calls[0]).toEqual({ kind: 'ssh', user: 'havn-admin', command: 'sudo -n bash -s', stdin: LAYOUT_PROBE })
  })

  it('a locked box gets the write through havn-admin sudo and the root tool', async () => {
    const { d, calls } = deps('locked')
    expect(await witnessToken(['havn-x', 'box'], ENV, d)).toBe(0)
    expect(calls.map((c) => c.kind)).toEqual(['ssh', 'ssh'])
    expect(calls[1]).toEqual({ kind: 'ssh', user: 'havn-admin', command: 'sudo -n bash -s', stdin: movedEnvScript(URL, TOKEN) })
  })

  it('a box that has not moved gets today\'s write as havn', async () => {
    const { d, calls } = deps('old')
    expect(await witnessToken(['havn-x', 'box'], ENV, d)).toBe(0)
    expect(calls.map((c) => c.kind)).toEqual(['ssh', 'havn'])
    expect(calls[1].stdin).toBe(writeEnvScript(URL, TOKEN))
  })

  it('a box it cannot reach is not written, before any token is issued', async () => {
    const { d, calls } = deps(null, 255)
    let fetched = false
    d.fetch = (async () => { fetched = true; return new Response('{}') }) as unknown as typeof fetch
    expect(await witnessToken(['havn-x', 'box'], ENV, d)).toBe(1)
    expect(fetched).toBe(false)
    expect(calls.map((c) => c.kind)).toEqual(['ssh'])
  })
})

describe.skipIf(!CAN_RUN_BOX_SCRIPTS)('the layout probe, run (card #308)', () => {
  /**
   * A stand-in for GNU stat -c '%u %F': answers from FAKE_STAT ("path=uid kind;..."),
   * fails for any other path. The probe never names ~havn/havn, so the link's state
   * cannot reach it; each case sets the link both ways to show that.
   */
  function run(markers: Record<string, string>, link: 'present' | 'missing') {
    const d = mkdtempSync(join(tmpdir(), 'probe-'))
    dirs.push(d)
    const bin = join(d, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'stat'), '#!/bin/sh\nIFS=";"; for kv in $FAKE_STAT; do [ "${kv%%=*}" = "$4" ] && { echo "${kv#*=}"; exit 0; }; done; exit 1\n', { mode: 0o755 })
    const fake = { ...markers, ...(link === 'present' ? { '/home/havn/havn': '1000 symbolic link' } : {}) }
    const r = spawnSync('bash', ['-s'], {
      input: LAYOUT_PROBE,
      encoding: 'utf-8',
      env: { PATH: `${bin}:/usr/bin:/bin`, FAKE_STAT: Object.entries(fake).map(([k, v]) => `${k}=${v}`).join(';') },
    })
    return { code: r.status, out: r.stdout }
  }
  const ROOT_MARKERS = { '/opt/havn/dist': '0 directory', '/etc/havn/havn.env': '0 regular file' }

  it('link missing but root markers present: locked, so the write goes through env-set', () => {
    expect(run(ROOT_MARKERS, 'missing')).toEqual({ code: 0, out: 'locked\n' })
    expect(run({ ...ROOT_MARKERS, '/etc/havn/havn.env': '0 regular empty file' }, 'missing').out).toBe('locked\n')
  })

  it('link present but root markers absent or not root\'s: old, so today\'s havn write', () => {
    expect(run({}, 'present').out).toBe('old\n')
    expect(run({ '/opt/havn/dist': '0 directory' }, 'present').out).toBe('old\n')
    expect(run({ ...ROOT_MARKERS, '/opt/havn/dist': '1000 directory' }, 'present').out).toBe('old\n')
    expect(run({ ...ROOT_MARKERS, '/etc/havn/havn.env': '0 symbolic link' }, 'present').out).toBe('old\n')
  })

  it('names only root-owned paths, with no pipe', () => {
    expect(LAYOUT_PROBE).not.toContain('/home/havn')
    expect(LAYOUT_PROBE).not.toMatch(/\|\s*grep/)
    expect(LAYOUT_PROBE).toContain("stat -c '%u %F' -- /opt/havn/dist")
    expect(LAYOUT_PROBE).toContain("stat -c '%u %F' -- /etc/havn/havn.env")
  })
})

describe('values are checked before they are sent (card #308)', () => {
  it('a token is letters, digits, dot, dash and underscore; a URL is a plain https address', () => {
    for (const ok of ['wt_0123', 'havn-leif.abc', 'A.b-c_d']) expect(() => checkSetting('T', ok, 'token')).not.toThrow()
    for (const bad of ['', 'a\nb', 'a\rb', 'a b', 'a"b', "a'b", 'a\\b', 'a=b', 'a$b']) expect(() => checkSetting('T', bad, 'token'), JSON.stringify(bad)).toThrow(/nothing was sent/)
    for (const ok of ['https://w.example', 'https://havn-audit.me.workers.dev', 'https://w.example:8443/v1/x']) expect(() => checkSetting('U', ok, 'url')).not.toThrow()
    for (const bad of ['http://w.example', 'https://w.example\nX=1', 'https://w.example/a b', 'https://w.example/?q=1', 'https://', 'https://-x.example', 'https://u@w.example']) {
      expect(() => checkSetting('U', bad, 'url'), JSON.stringify(bad)).toThrow(/nothing was sent/)
    }
  })

  it('witness-token refuses a URL with a line break before it asks the box, and a bad token before it writes', async () => {
    const a = deps('locked')
    expect(await witnessToken(['havn-x', 'box'], { ...ENV, HAVN_WITNESS_URL: 'https://w.example\nAUDIT_WITNESS_TOKEN=x' }, a.d)).toBe(2)
    expect(a.calls).toEqual([])
    const b = deps('locked')
    b.d.fetch = (async () => new Response(JSON.stringify({ token: 'tok\nNODE_OPTIONS=x' }))) as unknown as typeof fetch
    expect(await witnessToken(['havn-x', 'box'], ENV, b.d)).toBe(1)
    expect(b.calls.map((c) => c.stdin)).toEqual([LAYOUT_PROBE])
  })
})

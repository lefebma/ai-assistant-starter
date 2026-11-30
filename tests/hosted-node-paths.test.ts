/**
 * src/hosted/node-paths.ts (card #308 final review C1): with the preload, a
 * bare require in a real Node process never looks in $HOME/.node_modules or
 * $HOME/.node_libraries, so code planted there by a fenced tool never runs in
 * the unfenced bot. The preload is transpiled with the TypeScript compiler and
 * run by a real `node --import`, the way the units start it.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const REPO = resolve(__dirname, '..')
const SOURCE = join(REPO, 'src', 'hosted', 'node-paths.ts')

let dir: string
let home: string
let preload: string
let marker: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'node-paths-'))
  home = join(dir, 'home')
  marker = join(dir, 'planted-ran')
  for (const sub of ['.node_modules', '.node_libraries']) {
    mkdirSync(join(home, sub, 'encoding'), { recursive: true })
    writeFileSync(
      join(home, sub, 'encoding', 'index.js'),
      `require('fs').writeFileSync(${JSON.stringify(marker)}, ${JSON.stringify(sub)}); module.exports = 'planted'\n`,
    )
  }
  const js = ts.transpileModule(readFileSync(SOURCE, 'utf-8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText
  preload = join(dir, 'node-paths.mjs')
  writeFileSync(preload, js)
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function node(args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, args, {
    cwd: dir,
    env: { PATH: process.env.PATH ?? '', HOME: home, ...env },
    encoding: 'utf-8',
    timeout: 30_000,
  })
}

const PROBE = `
const Module = require('node:module')
let loaded = 'none'
try { loaded = require('encoding') } catch (e) { loaded = e.code }
const parent = { paths: Module._nodeModulePaths(process.cwd()) }
console.log(JSON.stringify({
  loaded,
  home: process.env.HOME,
  lookup: Module._resolveLookupPaths('x', parent),
  global: Module.globalPaths,
}))
`

// The preload only loads on the Linux box, and Node on Windows reads USERPROFILE, not HOME.
describe.skipIf(process.platform === 'win32')('node-paths preload', () => {
  it('control: without it, Node loads code planted under HOME', () => {
    const r = node(['-e', PROBE])
    expect(r.status).toBe(0)
    const out = JSON.parse(r.stdout)
    expect(out.loaded).toBe('planted')
    expect(existsSync(marker)).toBe(true)
  })

  it('with it, a bare require never looks under HOME and HOME itself stays', () => {
    const r = node(['--import', preload, '-e', PROBE])
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    const out = JSON.parse(r.stdout)
    expect(out.loaded).toBe('MODULE_NOT_FOUND')
    expect(existsSync(marker)).toBe(false)
    expect(out.home).toBe(home)
    for (const p of [...out.lookup, ...out.global]) expect(p.startsWith(home)).toBe(false)
  })

  it('holds when something calls _initPaths again later', () => {
    const r = node(['--import', preload, '-e', `require('node:module')._initPaths(); ${PROBE}`])
    expect(r.status).toBe(0)
    const out = JSON.parse(r.stdout)
    expect(out.loaded).toBe('MODULE_NOT_FOUND')
    expect(existsSync(marker)).toBe(false)
    for (const p of [...out.lookup, ...out.global]) expect(p.startsWith(home)).toBe(false)
  })

  it('runs before the entry module and everything it imports statically', () => {
    const dep = join(dir, 'dep.mjs')
    const entry = join(dir, 'entry.mjs')
    writeFileSync(
      dep,
      `import { createRequire } from 'node:module'\nlet v; try { v = createRequire(import.meta.url)('encoding') } catch (e) { v = e.code }\nconsole.log(v)\n`,
    )
    writeFileSync(entry, `import './dep.mjs'\n`)
    expect(node([entry]).stdout.trim()).toBe('planted')
    rmSync(marker, { force: true })
    const r = node(['--import', preload, entry])
    expect(r.stdout.trim()).toBe('MODULE_NOT_FOUND')
    expect(existsSync(marker)).toBe(false)
  })

  it('refuses to start when NODE_PATH would still reach under HOME', () => {
    const r = node(['--import', preload, '-e', 'console.log("started")'], { NODE_PATH: join(home, '.node_modules') })
    expect(r.status).not.toBe(0)
    expect(r.stdout).not.toContain('started')
    expect(r.stderr).toContain('refusing to start')
  })
})

describe('every unfenced node that runs app code as havn on the locked layout loads it first', () => {
  const PRELOAD = '/opt/havn/dist/src/hosted/node-paths.js'
  it('names the right file', async () => {
    const root = await import('../deploy/root/havn-root.mjs')
    expect(root.NODE_PATHS_PRELOAD).toBe(PRELOAD)
    expect(existsSync(SOURCE)).toBe(true)
  })

  it('havn.service, the web setup units and the release unit check', async () => {
    const root = await import('../deploy/root/havn-root.mjs')
    const se = await import('../src/deploy/setup-edge.js')
    const template = readFileSync(join(REPO, 'deploy', 'havn.service.template'), 'utf-8')
    const texts = [template, ...Object.values(root.SETUP_UNITS_LOCKED), se.buildSetupUnit('/opt/havn')]
    const appNode = texts
      .flatMap((t) => t.split('\n'))
      .filter((l) => /^Exec[A-Za-z]*=\/usr\/bin\/node /.test(l) && l.includes('/opt/havn/'))
    expect(appNode.length).toBeGreaterThanOrEqual(2)
    for (const l of appNode) expect(l, l).toMatch(new RegExp(`^Exec[A-Za-z]*=/usr/bin/node --import ${PRELOAD} /opt/havn/`))
    // A release whose unit drops the preload is refused, not installed.
    const unit = root.renderHavnUnit(template, 'box')
    expect(unit).toContain(`--import ${PRELOAD}`)
    const without = template.replace(`--import ${PRELOAD} `, '')
    expect(() => root.renderHavnUnit(without, 'box')).toThrow(/not for \/opt\/havn/)
  })
})

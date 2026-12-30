import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// install.mjs ships at the root of every bundle and runs with whatever Node
// the bundle carries, so it is exercised as the script it is, against a small
// fake bundle (card #123).
const SCRIPT = fileURLToPath(new URL('../scripts/install-payload.mjs', import.meta.url))

let dir: string
let bundle: string
let target: string

function run(...args: string[]) {
  return spawnSync(process.execPath, [join(bundle, 'install.mjs'), '--dir', target, ...args], { encoding: 'utf-8' })
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'install-payload-'))
  bundle = join(dir, 'bundle')
  target = join(dir, 'target dir (with spaces)')
  mkdirSync(join(bundle, 'app', 'dist'), { recursive: true })
  writeFileSync(join(bundle, 'app', 'VERSION'), '9.9.9\n')
  writeFileSync(join(bundle, 'app', 'dist', 'marker.txt'), 'new\n')
  mkdirSync(join(bundle, 'app', 'dist', 'scripts'), { recursive: true })
  writeFileSync(join(bundle, 'app', 'dist', 'scripts', 'setup-web.js'), '\n')
  writeFileSync(join(bundle, 'app', 'Setup Havn.cmd'), '@echo off\n')
  cpSync(SCRIPT, join(bundle, 'install.mjs'))
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('install.mjs', () => {
  it('copies the payload into the target and names the setup launcher', () => {
    const r = run()
    expect(r.status).toBe(0)
    expect(readFileSync(join(target, 'dist', 'marker.txt'), 'utf-8')).toBe('new\n')
    expect(r.stdout).toContain('Setup Havn.cmd')
  })

  it('marks a finished copy as complete', () => {
    expect(run('--open-setup').status).toBe(0)
    expect(existsSync(join(target, '.install-complete'))).toBe(true)
  })

  it('with --open-setup, copies again over a half-finished install (window closed partway)', () => {
    mkdirSync(join(target, 'dist'), { recursive: true })
    writeFileSync(join(target, 'VERSION'), '1.0.0\n')
    writeFileSync(join(target, 'dist', 'marker.txt'), 'old\n')
    const r = run('--open-setup')
    expect(r.status).toBe(0)
    expect(r.stdout).not.toContain('Already installed')
    expect(readFileSync(join(target, 'dist', 'marker.txt'), 'utf-8')).toBe('new\n')
    expect(existsSync(join(target, '.install-complete'))).toBe(true)
  })

  it('with --open-setup, counts a set-up install from before the marker as installed', () => {
    mkdirSync(join(target, 'dist'), { recursive: true })
    writeFileSync(join(target, 'VERSION'), '1.0.0\n')
    writeFileSync(join(target, '.env'), 'X=1\n')
    mkdirSync(join(target, 'dist', 'scripts'), { recursive: true })
    writeFileSync(join(target, 'dist', 'scripts', 'setup-web.js'), '\n')
    writeFileSync(join(target, 'Setup Havn.cmd'), '@echo off\n')
    const r = run('--open-setup')
    expect(r.stdout).toContain('Already installed')
    expect(readFileSync(join(target, 'VERSION'), 'utf-8')).toBe('1.0.0\n')
  })

  it('with --open-setup, does not trust the marker when setup is missing, and repairs it', () => {
    mkdirSync(join(target, 'dist'), { recursive: true })
    writeFileSync(join(target, '.install-complete'), 'x\n')
    writeFileSync(join(target, 'VERSION'), '1.0.0\n')
    const r = run('--open-setup')
    expect(r.stdout).not.toContain('Already installed')
    expect(existsSync(join(target, 'dist', 'scripts', 'setup-web.js'))).toBe(true)
  })

  it('does not mark a copy complete when the payload lacks setup', () => {
    rmSync(join(bundle, 'app', 'dist', 'scripts'), { recursive: true, force: true })
    expect(run('--open-setup').status).toBe(0)
    expect(existsSync(join(target, '.install-complete'))).toBe(false)
  })

  it('with --open-setup, leaves an existing install as it is', () => {
    mkdirSync(join(target, 'dist'), { recursive: true })
    writeFileSync(join(target, '.install-complete'), 'x\n')
    writeFileSync(join(target, 'VERSION'), '1.0.0\n')
    writeFileSync(join(target, 'dist', 'marker.txt'), 'old\n')
    writeFileSync(join(target, 'Setup Havn.cmd'), '@echo off\n')
    mkdirSync(join(target, 'dist', 'scripts'), { recursive: true })
    writeFileSync(join(target, 'dist', 'scripts', 'setup-web.js'), '\n')
    const r = run('--open-setup')
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('Already installed')
    expect(readFileSync(join(target, 'dist', 'marker.txt'), 'utf-8')).toBe('old\n')
    expect(readFileSync(join(target, 'VERSION'), 'utf-8')).toBe('1.0.0\n')
  })

  it('without --open-setup, still installs over a folder as before', () => {
    mkdirSync(join(target, 'dist'), { recursive: true })
    writeFileSync(join(target, 'VERSION'), '1.0.0\n')
    const r = run()
    expect(r.status).toBe(0)
    expect(readFileSync(join(target, 'VERSION'), 'utf-8')).toBe('9.9.9\n')
  })

  it('says plainly when the files cannot be copied, and exits non-zero', () => {
    writeFileSync(target, 'a file where the folder should go')
    const r = run('--open-setup')
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('Could not copy the files')
    expect(r.stderr).toContain('not a folder')
    expect(existsSync(join(target, 'dist'))).toBe(false)
  })
})

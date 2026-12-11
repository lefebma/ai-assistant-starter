/**
 * Auto-install must put exactly the approved release live, never main. The
 * manual /update apply path is unchanged and not exercised here.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { applyUpdate, sourceArchiveUrl, findExtractedRoot, checkExtractedVersion, getCurrentVersion } from '../src/updater.js'
import { PROJECT_ROOT } from '../src/env.js'
import { bundleAssetName } from '../src/update/plan.js'

const work = () => mkdtempSync(join(tmpdir(), 'pinned-work-'))

afterEach(() => vi.unstubAllGlobals())

describe('sourceArchiveUrl', () => {
  it('is the release tag archive, never main', () => {
    expect(sourceArchiveUrl('1.2.3')).toBe('https://github.com/lefebma/ai-assistant-starter/archive/refs/tags/v1.2.3.tar.gz')
    expect(sourceArchiveUrl('v1.2.3')).toBe('https://github.com/lefebma/ai-assistant-starter/archive/refs/tags/v1.2.3.tar.gz')
  })
  it('refuses anything that is not a plain version', () => {
    for (const bad of ['main', '1.2', '1.2.3-rc1', '../x', '1.2.3/../../main']) expect(() => sourceArchiveUrl(bad)).toThrow()
  })
})

describe('findExtractedRoot and checkExtractedVersion', () => {
  it('finds the one directory the archive unpacked to, whatever its name', () => {
    const d = mkdtempSync(join(tmpdir(), 'pinned-'))
    writeFileSync(join(d, 'update.tar.gz'), 'x')
    mkdirSync(join(d, 'ai-assistant-starter-1.2.3'))
    expect(findExtractedRoot(d)).toBe(join(d, 'ai-assistant-starter-1.2.3'))
    mkdirSync(join(d, 'another'))
    expect(() => findExtractedRoot(d)).toThrow()
  })
  it('accepts only a tree whose VERSION is the approved one', () => {
    const d = mkdtempSync(join(tmpdir(), 'pinned-v-'))
    writeFileSync(join(d, 'VERSION'), '1.2.3\n')
    expect(() => checkExtractedVersion(d, '1.2.3')).not.toThrow()
    expect(() => checkExtractedVersion(d, '1.2.4')).toThrow(/1\.2\.3/)
  })
})

describe('applyUpdate({ version }) on a source install', () => {
  it('refuses a version that is not plain without touching the network', async () => {
    const f = vi.fn()
    vi.stubGlobal('fetch', f)
    const r = await applyUpdate({ version: 'main', workDir: work() })
    expect(r.success).toBe(false)
    expect(f).not.toHaveBeenCalled()
  })

  it('downloads the tag archive, not main', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (u: string) => { urls.push(String(u)); return new Response('no', { status: 404 }) }))
    const r = await applyUpdate({ version: '99.1.0', workDir: work(), kind: 'source' })
    expect(r.success).toBe(false)
    expect(urls.some((u) => u.endsWith('/archive/refs/tags/v99.1.0.tar.gz'))).toBe(true)
    expect(urls.some((u) => u.includes('refs/heads/main'))).toBe(false)
  })

  it('fails with nothing swapped when the archive VERSION is not the approved version', async () => {
    // A tarball shaped like GitHub's, whose VERSION says something else.
    const src = mkdtempSync(join(tmpdir(), 'pinned-tar-'))
    mkdirSync(join(src, 'ai-assistant-starter-99.1.0'))
    writeFileSync(join(src, 'ai-assistant-starter-99.1.0', 'VERSION'), '99.0.9\n')
    writeFileSync(join(src, 'ai-assistant-starter-99.1.0', 'README.md'), 'not ours\n')
    const tgz = join(src, 'a.tar.gz')
    execFileSync('tar', ['-czf', tgz, '-C', src, 'ai-assistant-starter-99.1.0'])
    const body = readFileSync(tgz)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 200 })))
    const readmeBefore = readFileSync(resolve(PROJECT_ROOT, 'README.md'), 'utf-8')
    const before = getCurrentVersion()
    const r = await applyUpdate({ version: '99.1.0', workDir: work(), kind: 'source' })
    expect(r.success).toBe(false)
    expect(r.message).toContain('99.0.9')
    expect(getCurrentVersion()).toBe(before)
    expect(readFileSync(resolve(PROJECT_ROOT, 'README.md'), 'utf-8')).toBe(readmeBefore)
  })
})

describe('applyUpdate({ version }) on a bundle install', () => {
  it("looks the asset up by the release tag and refuses a payload whose app/VERSION is not the approved one", async () => {
    const src = mkdtempSync(join(tmpdir(), 'pinned-bundle-'))
    mkdirSync(join(src, 'app'))
    writeFileSync(join(src, 'app', 'VERSION'), '99.0.9\n')
    writeFileSync(join(src, 'app', 'package.json'), '{"name":"not-ours"}\n')
    const tgz = join(src, 'b.tar.gz')
    execFileSync('tar', ['-czf', tgz, '-C', src, 'app'])
    const body = readFileSync(tgz)
    const name = bundleAssetName('99.1.0', process.platform, process.arch)
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      const url = String(u)
      urls.push(url)
      if (url.endsWith('/releases/tags/v99.1.0')) {
        return new Response(JSON.stringify({ assets: [{ name, browser_download_url: 'https://example.invalid/asset.tgz' }] }), { status: 200 })
      }
      if (url === 'https://example.invalid/asset.tgz') return new Response(body, { status: 200 })
      return new Response('no', { status: 404 })
    }))
    const pkgBefore = readFileSync(resolve(PROJECT_ROOT, 'package.json'), 'utf-8')
    const before = getCurrentVersion()
    const r = await applyUpdate({ version: '99.1.0', workDir: work(), kind: 'bundle' })
    expect(r.success).toBe(false)
    expect(r.message).toContain('99.0.9')
    expect(urls[0]).toMatch(/\/releases\/tags\/v99\.1\.0$/)
    expect(urls.some((u) => u.includes('releases/latest') || u.includes('refs/heads/main'))).toBe(false)
    expect(getCurrentVersion()).toBe(before)
    expect(readFileSync(resolve(PROJECT_ROOT, 'package.json'), 'utf-8')).toBe(pkgBefore)
  })
})

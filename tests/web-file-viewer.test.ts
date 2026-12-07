import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
// @ts-expect-error plain ES module shipped to the browser, no type declarations
import * as v from '../public/app/viewer.js'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app')
const html = readFileSync(join(APP, 'index.html'), 'utf-8')
const js = readFileSync(join(APP, 'app.js'), 'utf-8')
const css = readFileSync(join(APP, 'app.css'), 'utf-8')

const MB = 1024 * 1024
const local = (kind: string, size = 10) => ({ name: 'f', path: 'f', url: '/x', kind, size })
const drive = (kind: string, extra: Record<string, unknown> = {}) => ({ name: 'f', id: 'i', url: '/x', openUrl: 'https://d', kind, mimeType: 'x/y', ...extra })

describe('viewerPlan', () => {
  it('shows text and markdown from the file, images and PDFs in place', () => {
    expect(v.viewerPlan(local('text'))).toEqual({ mode: 'text' })
    expect(v.viewerPlan(local('markdown'))).toEqual({ mode: 'text' })
    expect(v.viewerPlan(local('image'))).toEqual({ mode: 'embed' })
    expect(v.viewerPlan(local('pdf'))).toEqual({ mode: 'embed' })
  })

  it('says too large for text over the 1 MB the raw route serves inline', () => {
    expect(v.viewerPlan(local('text', MB))).toEqual({ mode: 'text' })
    expect(v.viewerPlan(local('markdown', MB + 1))).toEqual({ mode: 'too_large' })
  })

  it('shows details for any other type', () => {
    expect(v.viewerPlan(local('other'))).toEqual({ mode: 'details' })
  })

  it('follows the Drive plan: 25 MB cap, Google types with no file, fetched media', () => {
    expect(v.viewerPlan(drive('pdf', { size: 25 * MB + 1 }))).toEqual({ mode: 'too_large' })
    expect(v.viewerPlan(drive('other', { mimeType: 'application/vnd.google-apps.form' }))).toEqual({ mode: 'no_file' })
    expect(v.viewerPlan(drive('pdf', { size: 5 }))).toEqual({ mode: 'media' })
    expect(v.viewerPlan(drive('image'))).toEqual({ mode: 'media' })
    expect(v.viewerPlan(drive('text'))).toEqual({ mode: 'text' })
    expect(v.viewerPlan(drive('other'))).toEqual({ mode: 'details' })
  })
})

describe('formatSize and detailLines', () => {
  it('writes sizes in plain units', () => {
    expect(v.formatSize(0)).toBe('0 B')
    expect(v.formatSize(512)).toBe('512 B')
    expect(v.formatSize(2048)).toBe('2 KB')
    expect(v.formatSize(5 * MB)).toBe('5.0 MB')
    expect(v.formatSize(undefined)).toBe('')
    expect(v.formatSize('abc')).toBe('')
  })

  it('lists name, type and size for a file with no preview', () => {
    expect(v.detailLines({ name: 'a.bin', size: 2048 })).toEqual(['a.bin', 'Type: BIN file', 'Size: 2 KB'])
    expect(v.detailLines({ name: 'noext' })).toEqual(['noext'])
  })
})

describe('viewer page wiring', () => {
  it('sits inside the main chat area, after the chat box, not in the files panel', () => {
    const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'))
    expect(main).toContain('id="preview"')
    const aside = html.slice(html.indexOf('<aside id="right"'), html.indexOf('</aside>', html.indexOf('<aside id="right"')))
    expect(aside).not.toContain('id="preview"')
    expect(main).toContain('id="preview-close"')
    expect(main).toMatch(/id="preview-close"[^>]*>[\s\S]*?Back/)
  })

  it('covers the main area and is closed by Escape', () => {
    expect(css).toMatch(/\.preview\s*\{[^}]*position:\s*absolute/)
    expect(js).toMatch(/key !== 'Escape'[\s\S]{0,200}closePreview/)
    expect(js).toContain('viewerPlan')
  })

  it('never puts file content in innerHTML except through renderMarkdown', () => {
    const body = js.slice(js.indexOf('async function preview('), js.indexOf('function closePreview'))
    const uses = (body.match(/innerHTML\s*=\s*[^\r\n]+/g) ?? []).map((u) => u.trim())
    expect(uses).toEqual(['innerHTML = renderMarkdown(text)'])
  })
})

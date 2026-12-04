import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
// @ts-expect-error plain ES module shipped to the browser, no type declarations
import * as s from '../public/app/sources.js'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app')
const html = readFileSync(join(APP, 'index.html'), 'utf-8')
const js = readFileSync(join(APP, 'app.js'), 'utf-8')

const LOCAL = { id: 'local', name: 'Havn files' }
const drive = (account: string, state = 'ok') => ({ id: 'drive:' + account, name: 'Google Drive', account, state })
const oneDrive = { sources: [LOCAL, drive('a@x.com')], canConnectDrive: true, connect: 'relay' }
const twoDrives = { sources: [LOCAL, drive('a@x.com'), drive('b@x.com')], canConnectDrive: true, connect: 'relay' }
const CODES = ['unavailable', 'too_large', 'not_found', 'reconnect', 'not_connected']

describe('source picker', () => {
  it('no picker when there is only Havn files and Drive cannot be connected', () =>
    expect(s.showPicker({ sources: [LOCAL], canConnectDrive: false, connect: null })).toBe(false))

  it('shows the picker when Drive can be connected or is connected', () => {
    expect(s.showPicker({ sources: [LOCAL], canConnectDrive: true, connect: 'gog' })).toBe(true)
    expect(s.showPicker({ ...oneDrive, canConnectDrive: false })).toBe(true)
  })

  it('offers Google Drive to connect when none is connected', () =>
    expect(s.pickerOptions({ sources: [LOCAL], canConnectDrive: true, connect: 'relay' })).toEqual([
      { id: 'local', label: 'Havn files' },
      { id: 'drive:', label: 'Google Drive' },
    ]))

  it('leaves the account out with one Drive and names each with several', () => {
    expect(s.pickerOptions(oneDrive)).toEqual([
      { id: 'local', label: 'Havn files' },
      { id: 'drive:a@x.com', label: 'Google Drive' },
    ])
    expect(s.pickerOptions(twoDrives)).toEqual([
      { id: 'local', label: 'Havn files' },
      { id: 'drive:a@x.com', label: 'Google Drive (a@x.com)' },
      { id: 'drive:b@x.com', label: 'Google Drive (b@x.com)' },
    ])
  })

  it('copes with a missing or broken answer', () => {
    expect(s.pickerOptions(null)).toEqual([{ id: 'local', label: 'Havn files' }])
    expect(s.showPicker(undefined)).toBe(false)
  })
})

describe('remembered source', () => {
  it('uses the remembered source while it is still offered', () => {
    expect(s.STORAGE_KEY).toBe('havn.files.source')
    expect(s.resolveSource('drive:a@x.com', oneDrive)).toBe('drive:a@x.com')
    expect(s.resolveSource('drive:', { sources: [LOCAL], canConnectDrive: true, connect: 'relay' })).toBe('drive:')
  })
  it('a remembered source that is gone falls back to Havn files', () =>
    expect(s.resolveSource('drive:gone@x.com', oneDrive)).toBe('local'))
  it('garbage in storage falls back to Havn files', () => {
    expect(s.resolveSource('}{', oneDrive)).toBe('local')
    expect(s.resolveSource(null, oneDrive)).toBe('local')
  })
})

describe('views', () => {
  it('an unconnected Drive shows the connect view and a revoked one the reconnect view', () => {
    expect(s.viewFor('drive:', { sources: [LOCAL], canConnectDrive: true, connect: 'relay' })).toBe('connect')
    expect(s.viewFor('drive:a@x.com', { ...oneDrive, sources: [LOCAL, drive('a@x.com', 'reconnect')] })).toBe('reconnect')
    expect(s.viewFor('drive:a@x.com', oneDrive)).toBe('tree')
    expect(s.viewFor('local', oneDrive)).toBe('tree')
  })
  it('Show more appears only with a next page', () => {
    expect(s.needsMore({ nextPage: null })).toBe(false)
    expect(s.needsMore({ nextPage: 'P2' })).toBe(true)
  })
})

describe('urls and names', () => {
  it('builds encoded URLs', () => {
    expect(s.driveListUrl('a+b@x.com', 'F 1', 'P/2')).toBe('/api/web/sources/drive/list?account=a%2Bb%40x.com&folder=F%201&page=P%2F2')
    expect(s.driveListUrl('a@x.com', '', null)).toBe('/api/web/sources/drive/list?account=a%40x.com')
    expect(s.driveRawUrl('a+b@x.com', 'id&1')).toBe('/api/web/sources/drive/raw?account=a%2Bb%40x.com&id=id%261')
    expect(s.driveOpenUrl('a_b-1')).toBe('https://drive.google.com/open?id=a_b-1')
  })
  it('a Google Doc downloads as a PDF', () => {
    expect(s.downloadName({ name: 'Plan', mimeType: 'application/vnd.google-apps.document' })).toBe('Plan.pdf')
    expect(s.downloadName({ name: 'Sheet', mimeType: 'application/vnd.google-apps.spreadsheet' })).toBe('Sheet.pdf')
    expect(s.downloadName({ name: 'Deck', mimeType: 'application/vnd.google-apps.presentation' })).toBe('Deck.pdf')
    expect(s.downloadName({ name: 'a.pdf', mimeType: 'application/pdf' })).toBe('a.pdf')
  })
  it('every error code has plain text with no em dash', () => {
    for (const c of CODES) {
      expect(s.errorText(c)).toBeTruthy()
      expect(s.errorText(c)).not.toContain('—')
    }
    expect(s.errorText('unavailable')).toBe('Google Drive is not available right now. Try again in a minute.')
    expect(s.errorText('too_large')).toBe('This file is too large to preview here. Open it in Google Drive.')
    expect(s.errorText('not_found')).toBe('This file is no longer in Google Drive.')
    expect(s.errorText('reconnect')).toBe('Google Drive needs to be connected again.')
    expect(s.errorText('not_connected')).toBe('Google Drive needs to be connected again.')
  })
})

describe('Drive preview plan', () => {
  const MB = 1024 * 1024
  it('the cap is 25 MB', () => expect(s.MAX_PREVIEW_BYTES).toBe(25 * MB))
  it('a file over the cap is too large, whatever its kind', () => {
    expect(s.drivePreviewPlan({ kind: 'pdf', mimeType: 'application/pdf', size: 25 * MB + 1 })).toEqual({ mode: 'too_large' })
    expect(s.drivePreviewPlan({ kind: 'other', mimeType: 'application/zip', size: 30 * MB })).toEqual({ mode: 'too_large' })
  })
  it('a file at the cap or with no size is fetched', () => {
    expect(s.drivePreviewPlan({ kind: 'image', mimeType: 'image/png', size: 25 * MB })).toEqual({ mode: 'fetch' })
    expect(s.drivePreviewPlan({ kind: 'pdf', mimeType: 'application/vnd.google-apps.document' })).toEqual({ mode: 'fetch' })
  })
  it('Google Forms, Sites and shortcuts have no file', () => {
    for (const t of ['form', 'site', 'shortcut', 'drawing']) {
      expect(s.drivePreviewPlan({ kind: 'other', mimeType: 'application/vnd.google-apps.' + t })).toEqual({ mode: 'no_file' })
    }
  })
  it('Docs, Sheets and Slides are fetched as PDF', () => {
    for (const t of ['document', 'spreadsheet', 'presentation']) {
      expect(s.drivePreviewPlan({ kind: 'pdf', mimeType: 'application/vnd.google-apps.' + t })).toEqual({ mode: 'fetch' })
    }
  })
  it('images, PDFs, text and markdown are fetched; anything else is a download', () => {
    for (const kind of ['image', 'pdf', 'text', 'markdown']) expect(s.drivePreviewPlan({ kind, mimeType: 'x/y', size: 10 })).toEqual({ mode: 'fetch' })
    expect(s.drivePreviewPlan({ kind: 'other', mimeType: 'application/zip', size: 10 })).toEqual({ mode: 'other' })
  })
})

describe('preview blob type', () => {
  it('a PDF is always framed as a PDF, whatever the answer said', () => {
    expect(s.previewBlobType('pdf', 'text/html')).toBe('application/pdf')
    expect(s.previewBlobType('pdf', 'application/pdf')).toBe('application/pdf')
    expect(s.previewBlobType('pdf', '')).toBe('application/pdf')
  })
  it('an image is shown only with an allowed image type, parameters stripped', () => {
    expect(s.previewBlobType('image', 'image/png; charset=binary')).toBe('image/png')
    expect(s.previewBlobType('image', 'IMAGE/SVG+XML')).toBe('image/svg+xml')
    for (const t of ['image/jpeg', 'image/gif', 'image/webp']) expect(s.previewBlobType('image', t)).toBe(t)
    for (const t of ['text/html', 'image/x-icon', '', null, undefined]) expect(s.previewBlobType('image', t)).toBeNull()
  })
  it('other kinds get no blob', () => {
    expect(s.previewBlobType('text', 'text/plain')).toBeNull()
    expect(s.previewBlobType('other', 'application/pdf')).toBeNull()
  })
})

describe('sign-in link', () => {
  it('only an https link is used', () => {
    expect(s.safeSignInUrl('https://connect.gethavn.ai/start?x=1')).toBe('https://connect.gethavn.ai/start?x=1')
    for (const bad of ['http://connect.gethavn.ai/start', 'javascript:alert(1)', 'data:text/html,x', '', null, undefined, 42, {}]) {
      expect(s.safeSignInUrl(bad)).toBeNull()
    }
  })
})

describe('error words', () => {
  it('an unknown code falls back to the unavailable text', () => {
    for (const c of ['nope', 'constructor', 'toString', '__proto__', '', undefined]) {
      expect(s.errorText(c)).toBe('Google Drive is not available right now. Try again in a minute.')
    }
  })
})

describe('the page', () => {
  it('the page has the picker, the connect copy and a noopener link', () => {
    expect(html).toContain('id="source-picker"')
    expect(html.indexOf('id="source-picker"')).toBeLessThan(html.indexOf('id="tree"'))
    expect(js).toContain("from './sources.js'")
    expect(js).toContain('See your Google Drive files here, read only. Havn asks Google for permission to view them.')
    expect(js).toContain('Connect Google Drive')
    expect(html).toMatch(/id="preview-open"[^>]*rel="noopener"[^>]*>Open in Google Drive</)
    expect(js).toContain('Show more')
    expect(js).toMatch(/noopener/)
  })

  it('Drive previews explain themselves and the page keeps its retries', () => {
    expect(js).toContain('This kind of Google file opens in Google Drive.')
    // Images and PDFs are fetched first and shown from an object URL that is revoked when replaced.
    // The blob is rebuilt with a type the page chose, never framed as it came.
    expect(js).toContain('previewBlobType(entry.kind')
    expect(js).toContain('URL.createObjectURL(new Blob([blob], { type }))')
    expect(js).toContain('URL.revokeObjectURL(state.previewBlob)')
    // Only an https sign-in link is opened.
    expect(js).toContain('safeSignInUrl(r.url)')
    // A failed Show more leaves a Show more row to retry.
    expect(js).toMatch(/tree-more-error[^\n]*moreRow\(src, folder, page\)/)
  })
})

describe('choosing Drive folders (card #315)', () => {
  it('builds the folder URLs with the account and place encoded', () => {
    expect(s.foldersUrl('a+b@x.com')).toBe('/api/web/sources/drive/folders?account=a%2Bb%40x.com')
    expect(s.browseUrl('a@x.com', 'f1')).toBe('/api/web/sources/drive/browse?account=a%40x.com&parent=f1')
    expect(s.browseUrl('a@x.com', '', 'p~1')).toBe('/api/web/sources/drive/browse?account=a%40x.com&parent=root&page=p~1')
  })

  it('only real folders can be ticked, not My Drive or the shared places', () => {
    expect(s.isChoosable('1AbC')).toBe(true)
    for (const id of ['root', '_drives', '_shared', '', undefined]) expect(s.isChoosable(id)).toBe(false)
    expect(s.PICKER_ROOTS.map((r: { id: string }) => r.id)).toEqual(['root', '_drives', '_shared'])
  })

  it('toggles a folder in and out, never twice, never past the cap', () => {
    const a = s.toggleChoice([], { id: 'a', name: 'A' })
    expect(a).toEqual([{ id: 'a', name: 'A' }])
    expect(s.toggleChoice(a, { id: 'a', name: 'A' })).toEqual([])
    expect(s.toggleChoice(a, { id: 'root', name: 'My Drive' })).toBe(a)
    const full = Array.from({ length: s.MAX_FOLDERS }, (_, i) => ({ id: 'f' + i, name: 'F' + i }))
    expect(s.toggleChoice(full, { id: 'extra', name: 'Extra' })).toBe(full)
    expect(s.toggleChoice(full, { id: 'f0', name: 'F0' })).toHaveLength(s.MAX_FOLDERS - 1)
  })

  it('compares choices by id, order aside', () => {
    expect(s.sameChoice([{ id: 'a' }, { id: 'b' }], [{ id: 'b' }, { id: 'a' }])).toBe(true)
    expect(s.sameChoice([{ id: 'a' }], [{ id: 'a' }, { id: 'b' }])).toBe(false)
    expect(s.sameChoice(undefined, [])).toBe(true)
  })

  it('says how many folders are chosen', () => {
    expect(s.choiceSummary([])).toBe('No folders chosen')
    expect(s.choiceSummary([{ id: 'a' }])).toBe('1 folder chosen')
    expect(s.choiceSummary([{ id: 'a' }, { id: 'b' }])).toBe('2 folders chosen')
  })

  it('has words for the new errors', () => {
    expect(s.errorText('not_a_folder')).toBe('That is not a folder.')
    expect(s.PROMPT_TEXT).toContain('Choose which Google Drive folders')
  })

  it('wires the prompt, the button and the picker into the page', () => {
    expect(html).toContain('id="source-folders"')
    expect(html).toContain('id="folder-picker"')
    expect(js).toContain('needsSelection')
    expect(js).toContain("api.post('/api/web/sources/drive/folders'")
    expect(js).toContain('Choose folders')
  })
})

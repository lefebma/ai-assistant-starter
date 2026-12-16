import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { quietProblem, timeFormatLabel, quietSummary, quietPayload, updateHelp, formatClock } from '../public/app/general.js'
import { sentLabel } from '../public/app/history.js'
import { PAGES, navItems } from '../public/app/settings-nav.js'

const html = readFileSync(resolve(__dirname, '../public/app/index.html'), 'utf-8')
const js = readFileSync(resolve(__dirname, '../public/app/app.js'), 'utf-8')
const css = readFileSync(resolve(__dirname, '../public/app/app.css'), 'utf-8')

describe('General page helpers', () => {
  it('labels the clock', () => {
    expect(timeFormatLabel(true)).toBe('24-hour')
    expect(timeFormatLabel(false)).toBe('12-hour')
  })
  it('summarises quiet hours in the chosen clock', () => {
    expect(quietSummary({ start: '22:00', end: '07:00' }, false)).toBe('10:00 PM to 7:00 AM')
    expect(quietSummary({ start: '22:00', end: '07:00' }, true)).toBe('22:00 to 07:00')
    expect(quietSummary({ start: '00:30', end: '12:00' }, false)).toBe('12:30 AM to 12:00 PM')
    expect(quietSummary(null, true)).toBe('Not set')
    expect(quietSummary(null, false)).toBe('Not set')
  })
  it('sends no quiet hours when start and end match', () => {
    expect(quietPayload(true, '22:00', '07:00')).toEqual({ start: '22:00', end: '07:00' })
    expect(quietPayload(true, '08:00', '08:00')).toBeNull()
    expect(quietPayload(false, '22:00', '07:00')).toBeNull()
    expect(quietPayload(true, '', '07:00')).toBeNull()
  })
  it('refuses equal times while quiet hours are on, without saving', () => {
    expect(quietProblem(true, '08:00', '08:00')).toBe('Pick different start and end times.')
    expect(quietProblem(false, '08:00', '08:00')).toBe('')
    expect(quietProblem(true, '08:00', '09:00')).toBe('')
    expect(js).toContain('quietProblem(')
  })
  it('explains the update window or shows the warning', () => {
    const q = { start: '22:00', end: '07:00' }
    expect(updateHelp({ autoUpdate: { on: true, warning: null }, quietHours: q }, false)).toBe('Uses your quiet hours, 10:00 PM to 7:00 AM.')
    expect(updateHelp({ autoUpdate: { on: true, warning: 'Needs quiet hours of at least 2 hours to install.' }, quietHours: null }, false)).toBe(
      'Needs quiet hours of at least 2 hours to install.',
    )
  })
  it('formats a clock time', () => {
    const d = new Date(2026, 11, 9, 15, 42)
    expect(formatClock(d, true)).toBe('15:42')
    expect(formatClock(d, false)).toMatch(/3:42\s?PM/)
  })
})

describe('sent time follows the setting', () => {
  const now = new Date(2026, 11, 10, 12, 0).getTime()
  const at = new Date(2026, 11, 9, 15, 42).getTime()
  it('24-hour', () => expect(sentLabel(at, now, true)).toMatch(/15:42/))
  it('12-hour', () => expect(sentLabel(at, now, false)).toMatch(/3:42\s?PM/))
  it('unset keeps the browser default', () => expect(sentLabel(at, now)).toMatch(/\d/))
})

describe('General page wiring', () => {
  it('is the first page, tinted gray', () => {
    expect(PAGES[0]).toEqual({ id: 'general', label: 'General', tint: 'gray' })
    expect(navItems([{ id: 'connections', label: '' }, { id: 'general', label: '' }])[0]).toEqual({ id: 'general', label: 'General', tint: 'gray' })
  })
  it('has the section first in the dialog, hidden until loaded', () => {
    const settings = html.match(/<dialog id="settings"[\s\S]*?<\/dialog>/)?.[0] ?? ''
    expect(settings).toMatch(/<section id="general-section" data-page="general" aria-labelledby="general-title" hidden>/)
    expect(settings.indexOf('general-section')).toBeLessThan(settings.indexOf('export-section'))
    expect(settings.indexOf('general-section')).toBeLessThan(settings.indexOf('appearance-section'))
    for (const id of ['general-autoupdate', 'general-24h', 'general-tz', 'general-quiet', 'general-quiet-start', 'general-quiet-end']) {
      expect(settings).toContain('id="' + id + '"')
    }
    expect(settings).toMatch(/different start and end times/i)
  })
  it('app.js loads and saves one field at a time and has an icon', () => {
    expect(js).toContain("api.get('/api/web/general')")
    expect(js).toContain("api.post('/api/web/general'")
    expect(js).toContain("'page-general'")
    expect(js).toContain('Intl.supportedValuesOf')
    expect(css).toContain('.settings-nav-icon.tint-gray')
  })
  it('copy has no em dashes', () => {
    const section = html.match(/<section id="general-section"[\s\S]*?<\/section>/)?.[0] ?? ''
    expect(section).not.toContain('—')
    expect(readFileSync(resolve(__dirname, '../public/app/general.js'), 'utf-8')).not.toContain('—')
  })
})

describe('AI signature setting in General (card #314)', () => {
  it('has a switch, the line and a per-account list wired to the API', () => {
    expect(html).toContain('id="general-aisig"')
    expect(html).toContain('id="general-aisig-accounts"')
    expect(js).toContain('/api/web/ai-signature')
    expect(js).toContain('saveAiSig({ enabled: e.target.checked })')
  })
})

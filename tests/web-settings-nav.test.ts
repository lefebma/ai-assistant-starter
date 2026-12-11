/**
 * Settings as a two-pane window like the macOS Settings app (Marc, 2026-12-07):
 * pages listed on the left, the chosen one on the right. Plus the icon-only
 * Copy button under messages.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { navItems, pickPage, stepPage, PAGES } from '../public/app/settings-nav.js'

const html = readFileSync(resolve(__dirname, '../public/app/index.html'), 'utf-8')
const js = readFileSync(resolve(__dirname, '../public/app/app.js'), 'utf-8')
const css = readFileSync(resolve(__dirname, '../public/app/app.css'), 'utf-8')
const settings = html.match(/<dialog id="settings"[\s\S]*?<\/dialog>/)?.[0] ?? ''

describe('settings page list', () => {
  it('orders shown pages the macOS way, unknown pages last in markup order', () => {
    const items = navItems([
      { id: 'update', label: 'Update' },
      { id: 'usage', label: 'Usage' },
      { id: 'mystery', label: 'Mystery' },
      { id: 'appearance', label: 'Appearance' },
      { id: 'connections', label: 'Connections' },
    ])
    expect(items.map((i) => i.id)).toEqual(['connections', 'appearance', 'usage', 'update', 'mystery'])
    expect(items.find((i) => i.id === 'mystery')).toEqual({ id: 'mystery', label: 'Mystery', tint: 'slate' })
    expect(items.find((i) => i.id === 'usage').label).toBe('Voice usage') // it only counts voice calls
    expect(items[0]!.tint).toBe('blue')
  })

  it('keeps the page asked for, else the current one, else the first', () => {
    const items = navItems([{ id: 'connections', label: '' }, { id: 'usage', label: '' }])
    expect(pickPage(items, 'connections', 'usage')).toBe('usage')
    expect(pickPage(items, 'usage', undefined)).toBe('usage')
    expect(pickPage(items, 'usage', 'update')).toBe('usage') // update not shown: stay put
    expect(pickPage(items, 'export', undefined)).toBe('connections') // current went away
    expect(pickPage([], '', 'usage')).toBe('')
  })

  it('moves with Up, Down, Home and End and ignores other keys', () => {
    const items = navItems(PAGES.slice(0, 4).map((p) => ({ id: p.id, label: p.label })))
    expect(stepPage(items, 'general', 'ArrowDown')).toBe('connections')
    expect(stepPage(items, 'connections', 'ArrowDown')).toBe('appearance')
    expect(stepPage(items, 'general', 'ArrowUp')).toBe('general')
    expect(stepPage(items, 'appearance', 'End')).toBe('proactive')
    expect(stepPage(items, 'proactive', 'Home')).toBe('general')
    expect(stepPage(items, 'connections', 'ArrowRight')).toBe('appearance') // the row layout on a narrow screen
    expect(stepPage(items, 'appearance', 'ArrowLeft')).toBe('connections')
    expect(stepPage(items, 'connections', 'a')).toBeNull()
  })
})

describe('settings markup', () => {
  it('has a sidebar with the title, page list and version, and every section is a page', () => {
    expect(settings).toMatch(/<aside class="settings-side">[\s\S]*id="settings-title"[\s\S]*id="settings-nav"[\s\S]*id="settings-version"[\s\S]*<\/aside>/)
    const pages = [...settings.matchAll(/<section\b[^>]*data-page="([a-z]+)"/g)].map((m) => m[1])
    expect(pages.sort()).toEqual(['appearance', 'connections', 'devices', 'export', 'general', 'proactive', 'update', 'usage'])
    expect([...settings.matchAll(/<section\b/g)].length).toBe(pages.length)
    for (const id of pages) expect(js).toContain(`'page-${id}'`)
  })

  it('shows one page at a time without touching hidden, which still means not available', () => {
    expect(css).toMatch(/\.settings-body > section\.settings-off \{ display: none; \}/)
    expect(js).toMatch(/classList\.toggle\('settings-off'/)
    expect(js).toContain("openSettings('update')")
  })

  it('keeps the other .settings dialogs (Search, New project, Import) on the old single-column style', () => {
    expect(css).toMatch(/\.settings\[open\] \{ display: flex; flex-direction: column;/)
    expect(css).toMatch(/\.settings-head \{ display: flex;/)
    for (const rule of css.match(/^[^{}\n]*\{[^}]*height: min\(640px[^}]*\}/gm) ?? []) expect(rule.startsWith('#settings')).toBe(true)
    expect(html).toMatch(/<dialog id="search-dialog" class="settings/)
  })

  it('builds the page list before the dialog opens and keeps focus in the list on a rebuild', () => {
    const open = js.slice(js.indexOf('function openSettings(page)'), js.indexOf("$('open-settings')"))
    expect(open.indexOf('showSettingsPage(')).toBeLessThan(open.indexOf('showModal()'))
    expect(js).toContain('const hadFocus = list.contains(document.activeElement)')
  })

  it('stacks the list above the page on a narrow screen', () => {
    expect(css).toMatch(/@media \(max-width: 640px\)[\s\S]*\.settings-shell \{ flex-direction: column; \}/)
  })
})

describe('copy button', () => {
  it('shows the icon only; the word is for screen readers and the tooltip', () => {
    const fn = js.slice(js.indexOf('function copyButton('), js.indexOf('return h(\'div\', { class: \'msg-actions\' }'))
    expect(fn).toContain("class: 'sr-only'")
    expect(fn).not.toContain('msg-copy-label')
    expect(fn).toContain("'aria-label': 'Copy this message'")
    expect(fn).toContain("setIcon(ok ? 'check' : 'copy')")
    expect(css).toMatch(/\.sr-only \{[^}]*clip: rect\(0 0 0 0\)/)
  })
})

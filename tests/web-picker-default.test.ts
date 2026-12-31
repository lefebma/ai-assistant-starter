/**
 * ADO #231: on the ai-sdk runtime the Model picker lists full ids
 * (anthropic:claude-sonnet-5-6, ...) while /api/web/defaults names the alias
 * "sonnet". No choice matched it, so the picker got no Default entry and
 * showed nothing at all. A default the list does not offer still gets one.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app')
// Windows checks the file out with CRLF line endings.
const js = readFileSync(join(APP, 'app.js'), 'utf-8').replace(/\r\n/g, '\n')

class FakeOption {
  constructor(
    public text: string,
    public value: string,
  ) {}
}

type FakeSelect = { textContent: string; options: FakeOption[]; append(o: FakeOption): void }

function newSelect(): FakeSelect {
  return {
    textContent: 'old',
    options: [],
    append(o) {
      this.options.push(o)
    },
  }
}

// The real function from the page, run against a stand-in select.
const start = js.indexOf('function fillPicker(')
const end = js.indexOf('\n}\n', start)
const fillPicker = new Function('Option', js.slice(start, end + 2) + '\nreturn fillPicker')(FakeOption) as (
  select: FakeSelect,
  choices: Array<[string, string]>,
  defaultValue: string | null,
  defaultName?: string | null,
) => void

const pStart = js.indexOf('function pickerDefaultsFor(')
const pEnd = js.indexOf('\n}\n', pStart)
type Box = { model: { ref: string; name: string } | null; efforts: Record<string, string | null> }
const pickerDefaultsFor = new Function(js.slice(pStart, pEnd + 2) + '\nreturn pickerDefaultsFor')() as (
  stored: string | null,
  defaults: { model: string | null; effort: string | null },
  box: Box,
) => { model: string | null; modelName: string | null; effort: string | null }

const shown = (s: FakeSelect) => s.options.map((o) => [o.value, o.text])

describe('model and effort pickers always offer the default', () => {
  it('found the page function', () => {
    expect(start).toBeGreaterThan(-1)
  })

  it('a default the list does not offer (alias against full ids) still gets a Default entry', () => {
    const s = newSelect()
    fillPicker(
      s,
      [
        ['anthropic:claude-haiku-5-5', 'Claude Haiku 5.5'],
        ['anthropic:claude-sonnet-5-6', 'Claude Sonnet 5.6'],
      ],
      'sonnet',
    )
    expect(shown(s)).toEqual([
      ['', 'Default'],
      ['anthropic:claude-haiku-5-5', 'Claude Haiku 5.5'],
      ['anthropic:claude-sonnet-5-6', 'Claude Sonnet 5.6'],
    ])
  })

  it('a default the list offers is marked in place, with no extra entry', () => {
    const s = newSelect()
    fillPicker(
      s,
      [
        ['haiku', 'Claude Haiku'],
        ['sonnet', 'Claude Sonnet'],
      ],
      'sonnet',
    )
    expect(shown(s)).toEqual([
      ['haiku', 'Claude Haiku'],
      ['', 'Claude Sonnet (default)'],
    ])
  })

  it('no known default shows a plain Default first', () => {
    const s = newSelect()
    fillPicker(s, [['low', 'Low']], null)
    expect(shown(s)).toEqual([
      ['', 'Default'],
      ['low', 'Low'],
    ])
  })

  it('every case leaves exactly one entry for the empty value, so the picker is never blank', () => {
    for (const d of ['sonnet', 'haiku', null, 'gone']) {
      const s = newSelect()
      fillPicker(s, [['haiku', 'Claude Haiku']], d)
      expect(s.options.filter((o) => o.value === '')).toHaveLength(1)
    }
  })

  it('a default the list does not offer is named when the box says which model it is', () => {
    const s = newSelect()
    fillPicker(s, [['anthropic:claude-sonnet-5-6', 'Claude Sonnet 5.6']], null, 'Claude Sonnet 5')
    expect(shown(s)).toEqual([
      ['', 'Claude Sonnet 5 (default)'],
      ['anthropic:claude-sonnet-5-6', 'Claude Sonnet 5.6'],
    ])
  })
})

describe('what default means for a chat (ADO #232)', () => {
  const box: Box = {
    model: { ref: 'anthropic:claude-sonnet-5-6', name: 'Claude Sonnet 5.6' },
    efforts: { '': 'medium', 'anthropic:claude-sonnet-5-6': 'medium', 'anthropic:claude-fable-5-2': 'high', 'openai:gpt-5.5': 'medium', 'anthropic:claude-haiku-5-5': null },
  }
  const old = { model: 'sonnet', effort: null }

  it('found the page function', () => {
    expect(pStart).toBeGreaterThan(-1)
  })

  it('the box names its default model; the alias from /api/web/defaults is not used', () => {
    expect(pickerDefaultsFor(null, old, box)).toEqual({ model: 'anthropic:claude-sonnet-5-6', modelName: 'Claude Sonnet 5.6', effort: 'medium' })
  })

  it('the effort default follows the model the chat has chosen', () => {
    expect(pickerDefaultsFor('anthropic:claude-fable-5-2', old, box).effort).toBe('high')
    expect(pickerDefaultsFor('openai:gpt-5.5', old, box).effort).toBe('medium')
    expect(pickerDefaultsFor('anthropic:claude-haiku-5-5', old, box).effort).toBeNull()
  })

  it('a default model the list does not offer: no ref, but its name', () => {
    const r = pickerDefaultsFor(null, old, { model: { ref: '', name: 'Claude Sonnet 5' }, efforts: { '': 'high' } })
    expect(r).toEqual({ model: null, modelName: 'Claude Sonnet 5', effort: 'high' })
  })

  it('a box too old to say keeps the earlier behaviour', () => {
    expect(pickerDefaultsFor(null, { model: 'sonnet', effort: 'high' }, { model: null, efforts: {} })).toEqual({ model: 'sonnet', modelName: null, effort: 'high' })
    expect(pickerDefaultsFor('constructor', { model: null, effort: 'low' }, { model: null, efforts: {} }).effort).toBe('low')
  })
})

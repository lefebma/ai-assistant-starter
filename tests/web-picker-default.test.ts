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
) => void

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
})
